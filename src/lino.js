/**
 * Links Notation serialization for reports (#76).
 *
 * dss reports are plain JSON-safe objects. This module renders them as
 * Links Notation -- the portable text form of the Associative Tech Stack --
 * and parses them back. `--json` stays the machine format; see
 * docs/links-notation.md for the grammar.
 */

import { decode, encode } from 'lino-objects-codec';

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
 * Render a report (or any JSON-safe object or array) as Links Notation:
 * one `( )` block per object or array at every level, `key value` lines
 * for object members and bare values for array items, two spaces of
 * indentation per level. Strings are quoted. There are no `-:` markers,
 * no root identifier and no definite terms, matching the convention used
 * across the Associative Tech Stack repositories.
 * @param {object|any[]} report
 * @returns {string} Links Notation text without a trailing newline.
 */
export function reportToLino(report) {
  return encode({ obj: jsonSafe(report) });
}

/**
 * Parse Links Notation back into a plain object or array. Numbers, `null`,
 * booleans and quoted strings keep their JSON types.
 * @param {string} text
 * @returns {object|any[]}
 */
export function reportFromLino(text) {
  return decode({ notation: text });
}
