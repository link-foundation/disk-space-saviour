/**
 * Configuration from CLI arguments, environment and Links Notation files
 * (#76), following the `lino-arguments` precedence chain
 * (link-foundation/lino-arguments):
 *
 *   CLI arguments > environment (DSS_*) > --configuration file >
 *   cwd `.lenv` > cwd `.lino` > option defaults.
 *
 * `.lenv` is the flat env-style form (`KEY: value` lines, comments with
 * `#`); `.lino` is the nested Links Notation form parsed by `src/lino.js`.
 * Consent flags are never configurable: a config file must not be able to
 * enable deletion consent (`--yes`, `--remove-*`, `--allow-dirty-*` and
 * friends stay CLI-only).
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { reportFromLino } from './lino.js';
import { DEFAULTS } from './options.js';

/**
 * CLI option names (kebab-case) that environment and config files may set.
 * Everything else -- consent, goals, session flags -- stays CLI-only.
 */
export const CONFIGURABLE = [
  'tier',
  'depth',
  'recursive',
  'container',
  'container-root',
  'max-depth',
  'scan-budget',
  'only',
  'exclude',
  'scanner',
  'min-size',
  'gap-min-size',
  'older-than',
  'stale-age',
  'inactive',
  'journal-keep',
  'docker',
  'ignore-unreadable',
  'no-native',
  'jobs',
  'cache-dir',
  'audit-dir',
  'backup-dir',
  'include-volumes',
];

const CONFIGURABLE_SET = new Set(CONFIGURABLE);

/** Options whose value must end up as a real boolean. */
const BOOLEAN_OPTIONS = new Set([
  'recursive',
  'docker',
  'ignore-unreadable',
  'no-native',
  'include-volumes',
]);

/** Options that accept repeated values (comma-separated in `.lenv`). */
const LIST_OPTIONS = new Set([
  'container',
  'container-root',
  'only',
  'exclude',
  'scanner',
]);

/** Static defaults for the `dss options` schema; `null` means computed. */
const SCHEMA_DEFAULTS = {
  tier: 'safe',
  depth: 3,
  recursive: false,
  container: [],
  'container-root': [],
  'max-depth': 6,
  'scan-budget': '10m',
  only: [],
  exclude: [],
  scanner: DEFAULTS.scanners,
  'min-size': '1M',
  'gap-min-size': '100M',
  'older-than': '1h',
  'stale-age': '1h',
  inactive: '30d',
  'journal-keep': '512M',
  docker: null,
  'ignore-unreadable': false,
  'no-native': false,
  jobs: null,
  'cache-dir': null,
  'audit-dir': null,
  'backup-dir': null,
  'include-volumes': false,
};

/** Environment variable name for a CLI option: `cache-dir` -> `DSS_CACHE_DIR`. */
export function envName(name) {
  return `DSS_${name.replaceAll('-', '_').toUpperCase()}`;
}

/** Normalise UPPER_CASE, camelCase, snake_case and PascalCase to kebab-case. */
function kebabKey(key) {
  return String(key)
    .replaceAll('_', '-')
    .replaceAll(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase();
}

/** Thrown for malformed or missing configuration files; exit code 2. */
export class ConfigError extends Error {}

function configError(message) {
  return new ConfigError(message);
}

/**
 * Parse `.lenv` text: `KEY: value` lines. Blank lines and `#` comments are
 * ignored; values keep their spaces and may contain colons. Lines without a
 * `: ` separator are ignored.
 * @param {string} text
 * @returns {Record<string, string>}
 */
export function readLenv(text) {
  const values = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) {
      continue;
    }
    const separator = trimmed.indexOf(': ');
    if (separator < 0) {
      continue;
    }
    const key = trimmed.slice(0, separator).trim();
    if (key !== '') {
      values[key] = trimmed.slice(separator + 2);
    }
  }
  return values;
}

/** Coerce a `.lenv` string to the declared option type. */
function coerceLenv(name, value) {
  if (BOOLEAN_OPTIONS.has(name)) {
    const lowered = value.trim().toLowerCase();
    if (lowered === 'true' || lowered === '1') {
      return true;
    }
    if (lowered === 'false' || lowered === '0') {
      return false;
    }
    throw configError(
      `${envName(name)} must be a boolean (true, false, 1 or 0)`
    );
  }
  return value;
}

/** Validate a `.lino` value against the declared option type. */
function checkLino(name, value) {
  if (BOOLEAN_OPTIONS.has(name)) {
    if (typeof value !== 'boolean') {
      throw configError(`.lino option ${name} must be true or false`);
    }
    return value;
  }
  if (LIST_OPTIONS.has(name)) {
    const valid =
      typeof value === 'string' ||
      (Array.isArray(value) &&
        value.every((entry) => typeof entry === 'string'));
    if (!valid) {
      throw configError(
        `.lino option ${name} must be a string or a list of strings`
      );
    }
    return value;
  }
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw configError(`.lino option ${name} must be a string or a number`);
  }
  return value;
}

/**
 * Parse `.lino` config text (nested Links Notation) into option values keyed
 * by kebab-case CLI name. Unknown keys are ignored; known keys are validated.
 * @param {string} text
 * @returns {Record<string, unknown>}
 */
export function readLinoConfig(text) {
  const parsed = reportFromLino(text);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw configError('.lino config must be a ( ) block of key value lines');
  }
  const values = {};
  for (const [key, value] of Object.entries(parsed)) {
    const name = kebabKey(key);
    if (!CONFIGURABLE_SET.has(name)) {
      continue;
    }
    values[name] = checkLino(name, value);
  }
  return values;
}

/** Map `.lenv` keys (`DSS_MIN_SIZE`) to option values keyed by CLI name. */
function lenvToValues(entries) {
  const values = {};
  for (const [key, value] of Object.entries(entries)) {
    const name = kebabKey(key.replace(/^DSS_/, ''));
    if (!CONFIGURABLE_SET.has(name)) {
      continue;
    }
    values[name] = coerceLenv(name, value);
  }
  return values;
}

function readTextFile(file) {
  return readFileSync(file, 'utf8');
}

function parseConfigFile(file) {
  if (file.endsWith('.lenv')) {
    return lenvToValues(readLenv(readTextFile(file)));
  }
  if (file.endsWith('.lino')) {
    return readLinoConfig(readTextFile(file));
  }
  throw configError(`configuration file ${file} must end in .lenv or .lino`);
}

/**
 * Resolve configuration below the CLI layer. Precedence, lowest to highest:
 * cwd `.lino`, cwd `.lenv`, the `--configuration` file, then `DSS_*`
 * environment variables. CLI arguments are merged on top by the caller.
 * @param {{cwd?: string, configuration?: string|null, env?: Record<string, string|undefined>}} [context]
 * @returns {{values: Record<string, unknown>, files: string[]}}
 */
export function loadConfig({
  cwd = process.cwd(),
  configuration = null,
  env = process.env,
} = {}) {
  const values = {};
  const files = [];

  const linoFile = join(cwd, '.lino');
  if (existsSync(linoFile)) {
    Object.assign(values, readLinoConfig(readTextFile(linoFile)));
    files.push(linoFile);
  }

  const lenvFile = join(cwd, '.lenv');
  if (existsSync(lenvFile)) {
    Object.assign(values, lenvToValues(readLenv(readTextFile(lenvFile))));
    files.push(lenvFile);
  }

  if (configuration) {
    if (!existsSync(configuration)) {
      throw configError(`configuration file not found: ${configuration}`);
    }
    Object.assign(values, parseConfigFile(configuration));
    files.push(configuration);
  }

  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || !key.startsWith('DSS_')) {
      continue;
    }
    const name = kebabKey(key.slice(4));
    if (!CONFIGURABLE_SET.has(name)) {
      continue;
    }
    values[name] = coerceLenv(name, value);
  }

  return { values, files };
}

/**
 * The option schema for `dss options`: one entry per configurable option
 * with its CLI name, type, environment alias and static default.
 * @param {Record<string, {type: string, multiple?: boolean}>} options CLI option table
 * @returns {{schema: string, options: Array<object>}}
 */
export function optionSchema(options) {
  return {
    schema: 'disk-space-saviour/options/1',
    options: CONFIGURABLE.map((name) => ({
      name,
      type:
        options[name]?.multiple === true
          ? `${options[name]?.type ?? 'string'}[]`
          : (options[name]?.type ?? 'string'),
      env: envName(name),
      default: SCHEMA_DEFAULTS[name] ?? null,
    })),
  };
}
