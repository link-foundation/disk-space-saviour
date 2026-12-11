/**
 * Configuration from CLI arguments, environment and Links Notation files
 * (#76): `.lenv` and `.lino` parsing, precedence, `dss options`, and the
 * rule that consent flags stay CLI-only.
 */

import { describe, it, expect } from 'test-anywhere';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { runCli } from '../src/cli.js';
import {
  CONFIGURABLE,
  ConfigError,
  envName,
  loadConfig,
  optionSchema,
  readLenv,
  readLinoConfig,
} from '../src/config.js';
import { reportFromLino, reportToLino } from '../src/lino.js';
import { DEFAULTS } from '../src/options.js';
import { fakeApi, fakeIo } from './helpers/doubles.js';
import { tempRoot } from './helpers/fixtures.js';

describe('readLenv', () => {
  it('parses KEY: value lines, skipping comments and blanks', () => {
    expect(
      readLenv(
        ['# comment', '', 'DSS_TIER: moderate', 'DSS_MIN_SIZE: 512M'].join('\n')
      )
    ).toEqual({ DSS_TIER: 'moderate', DSS_MIN_SIZE: '512M' });
  });

  it('keeps colons inside values and ignores lines without a separator', () => {
    expect(readLenv('DSS_EXCLUDE: /a: b\nno separator')).toEqual({
      DSS_EXCLUDE: '/a: b',
    });
  });
});

describe('readLinoConfig', () => {
  it('reads a block and normalises key styles', () => {
    expect(readLinoConfig('(\n  tier "moderate"\n  minSize "512M"\n)')).toEqual(
      { tier: 'moderate', 'min-size': '512M' }
    );
  });

  it('accepts lists as strings or arrays and ignores unknown keys', () => {
    expect(
      readLinoConfig(
        '(\n  scanner (\n    "global"\n    "projects"\n  )\n  bogus "x"\n)'
      )
    ).toEqual({ scanner: ['global', 'projects'] });
    expect(readLinoConfig('(\n  scanner "global"\n)')).toEqual({
      scanner: 'global',
    });
  });

  it('rejects wrong types and non-object documents', () => {
    expect(() => readLinoConfig('(\n  recursive "yes"\n)')).toThrow(
      ConfigError
    );
    expect(() => readLinoConfig('(\n  tier true\n)')).toThrow(ConfigError);
    expect(() => readLinoConfig('( "a" )')).toThrow(ConfigError);
  });

  it('round-trips a config written with reportToLino', () => {
    const text = reportToLino({
      tier: 'moderate',
      minSize: '512M',
      scanner: ['global'],
    });
    expect(readLinoConfig(text)).toEqual({
      tier: 'moderate',
      'min-size': '512M',
      scanner: ['global'],
    });
  });
});

describe('loadConfig', () => {
  it('layers .lino, .lenv, --configuration and environment', () => {
    const root = tempRoot('dss-config-');
    writeFileSync(
      join(root, '.lino'),
      '(\n  tier "safe"\n  min-size "1M"\n)\n'
    );
    writeFileSync(join(root, '.lenv'), 'DSS_TIER: moderate\n');
    const explicit = join(root, 'explicit.lino');
    writeFileSync(explicit, '(\n  tier "safe"\n)\n');
    const { values, files } = loadConfig({
      cwd: root,
      configuration: explicit,
      env: { DSS_MIN_SIZE: '512M', TIER: 'aggressive' },
    });
    expect(values).toEqual({ tier: 'safe', 'min-size': '512M' });
    expect(files).toEqual([join(root, '.lino'), join(root, '.lenv'), explicit]);
  });

  it('coerces environment booleans and rejects bad ones', () => {
    expect(loadConfig({ env: { DSS_RECURSIVE: '1' } }).values).toEqual({
      recursive: true,
    });
    expect(() => loadConfig({ env: { DSS_RECURSIVE: 'maybe' } })).toThrow(
      ConfigError
    );
  });

  it('rejects a missing or wrongly named configuration file', () => {
    const root = tempRoot('dss-config-');
    expect(() =>
      loadConfig({ configuration: join(root, 'nope.lino') })
    ).toThrow(ConfigError);
    const text = join(root, 'cfg.txt');
    writeFileSync(text, 'DSS_TIER: safe\n');
    expect(() => loadConfig({ configuration: text })).toThrow(ConfigError);
  });

  it('maps option names to environment variables', () => {
    expect(envName('cache-dir')).toBe('DSS_CACHE_DIR');
    expect(envName('jobs')).toBe('DSS_JOBS');
  });

  it('describes the configurable options', () => {
    const schema = optionSchema({
      tier: { type: 'string' },
      scanner: { type: 'string', multiple: true },
      recursive: { type: 'boolean' },
    });
    expect(schema.schema).toBe('disk-space-saviour/options/1');
    expect(schema.options.map((option) => option.name)).toEqual(CONFIGURABLE);
    const byName = Object.fromEntries(
      schema.options.map((option) => [option.name, option])
    );
    expect(byName['min-size']).toEqual({
      name: 'min-size',
      type: 'string',
      env: 'DSS_MIN_SIZE',
      default: '1M',
    });
    expect(byName.scanner.type).toBe('string[]');
    expect(byName.scanner.default).toEqual(DEFAULTS.scanners);
    expect(byName.recursive.type).toBe('boolean');
    expect(byName.jobs.default).toBe(null);
  });
});

describe('runCli configuration', () => {
  /** Common argv: hermetic state, JSON output, config file. */
  function scanArgs(root, file, command = 'scan') {
    return [
      command,
      '--fresh',
      '--json',
      '--audit-dir',
      join(root, 'audit'),
      '--configuration',
      file,
    ];
  }

  it('applies a --configuration .lino file to scan options', async () => {
    const root = tempRoot('dss-config-');
    const file = join(root, 'cfg.lino');
    writeFileSync(file, '(\n  tier "moderate"\n  min-size "512M"\n)\n');
    const api = fakeApi();
    const code = await runCli(scanArgs(root, file), {
      io: fakeIo(),
      api,
      env: {},
    });
    expect(code).toBe(0);
    const options = api.calls[0][1];
    expect(options.tier).toBe('moderate');
    expect(options.minSize).toBe('512M');
  });

  it('lets CLI flags win over environment and config files', async () => {
    const root = tempRoot('dss-config-');
    const file = join(root, 'cfg.lino');
    writeFileSync(file, '(\n  tier "moderate"\n)\n');
    const api = fakeApi();
    await runCli([...scanArgs(root, file), '--tier', 'safe'], {
      io: fakeIo(),
      api,
      env: { DSS_TIER: 'aggressive' },
    });
    expect(api.calls[0][1].tier).toBe('safe');
  });

  it('lets environment win over config files', async () => {
    const root = tempRoot('dss-config-');
    const file = join(root, 'cfg.lino');
    writeFileSync(file, '(\n  tier "moderate"\n)\n');
    const api = fakeApi();
    await runCli(scanArgs(root, file), {
      io: fakeIo(),
      api,
      env: { DSS_TIER: 'aggressive' },
    });
    expect(api.calls[0][1].tier).toBe('aggressive');
  });

  it('never lets config enable deletion consent', async () => {
    const root = tempRoot('dss-config-');
    const file = join(root, 'cfg.lino');
    writeFileSync(file, '(\n  yes true\n  remove-container "web"\n)\n');
    const api = fakeApi();
    await runCli(scanArgs(root, file, 'clean'), {
      io: fakeIo(),
      api,
      env: {},
    });
    const cleanOptions = api.calls.at(-1)[1];
    expect(cleanOptions.dryRun).toBe(true);
    expect(cleanOptions.removeContainers).toBe(undefined);
  });

  it('exits 2 for a missing configuration file', async () => {
    const io = fakeIo();
    const code = await runCli(
      ['scan', '--configuration', '/no/such/file.lino'],
      {
        io,
        api: fakeApi(),
        env: {},
      }
    );
    expect(code).toBe(2);
    expect(io.err).toContain(
      'dss: configuration file not found: /no/such/file.lino'
    );
    expect(io.err.at(-1)).toBe('Run `dss --help` for usage.');
  });
});

describe('dss options', () => {
  it('lists configurable options in Links Notation and JSON', async () => {
    const linoIo = fakeIo();
    expect(await runCli(['options'], { io: linoIo, env: {} })).toBe(0);
    const schema = reportFromLino(linoIo.out[0]);
    expect(schema.schema).toBe('disk-space-saviour/options/1');
    expect(schema.options.map((option) => option.name)).toEqual(CONFIGURABLE);

    const jsonIo = fakeIo();
    expect(await runCli(['options', '--json'], { io: jsonIo, env: {} })).toBe(
      0
    );
    expect(JSON.parse(jsonIo.out[0])).toEqual(schema);
  });
});
