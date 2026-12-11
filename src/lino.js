/**
 * Links Notation serialization for reports (#76).
 *
 * dss reports are plain JSON-safe objects. This module renders them as
 * nested indented Links Notation -- the portable text form of the
 * Associative Tech Stack -- and parses them back. `--json` stays the
 * machine format; see docs/links-notation.md for the grammar.
 */

import { formatIndented, parseIndented } from 'lino-objects-codec';

/**
 * Normalize a value with JSON semantics so both representations agree:
 * keys with `undefined` values are dropped, Dates become ISO strings, and
 * anything JSON cannot represent throws here exactly as it would in
 * `--json`.
 * @param {any} value
 */
function jsonSafe(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * Render a report (or any JSON-safe object) as nested indented Links
 * Notation. The root line is `<id>:`, every nesting level indents two
 * spaces, scalar entries are `key value` lines and array entries use the
 * `-:` marker. Strings that could be misread (colons, quotes, newlines,
 * `#` comments, leading/trailing spaces) are single-quoted.
 * @param {object} report
 * @param {object} [options]
 * @param {string} [options.id='report'] Root identifier.
 * @returns {string} Links Notation text without a trailing newline.
 */
export function reportToLino(report, options = {}) {
  const { id = 'report' } = options;
  return formatIndented({ id, obj: jsonSafe(report), nested: true });
}

/**
 * Parse nested indented Links Notation back into a plain object. Numbers,
 * `null`, booleans and quoted strings keep their JSON types; the root
 * identifier is discarded because reports carry their own `schema`.
 * @param {string} text
 * @returns {object}
 */
export function reportFromLino(text) {
  return parseIndented({ text, nested: true }).obj;
}
