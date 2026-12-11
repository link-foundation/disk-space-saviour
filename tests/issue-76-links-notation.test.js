/**
 * Links Notation is the default report representation (#76). The codec
 * round-trips must be exact: what `reportToLino` writes, `reportFromLino`
 * reads back with JSON types, escaping and deep nesting intact, and the
 * result must equal what `--json` would have produced.
 */

import { describe, it, expect } from 'test-anywhere';

import { reportFromLino, reportToLino } from '../src/lino.js';

/** Round-trip a value through the Links Notation text form. */
function roundTrips(value) {
  return reportFromLino(reportToLino(value));
}

/** The value `--json` would show for the same input. */
function asJson(value) {
  return JSON.parse(JSON.stringify(value));
}

/** A report-shaped object exercising every field family a scan emits. */
function sampleReport() {
  return {
    schema: 'disk-space-saviour/report/1',
    tool: 'disk-space-saviour',
    createdAt: '2026-12-11T14:28:05.123Z',
    durationMs: 4210,
    aborted: false,
    jobs: 4,
    host: { env: 'local', label: 'konard@thinkpad', platform: 'linux' },
    options: { tier: 'safe', roots: ['/home/konard'], scanners: ['global'] },
    environments: {
      host: { free: 66571993088, used: 82176892928, total: 148748886016 },
    },
    items: [
      {
        rule: 'pip-cache',
        tier: 'safe',
        kind: 'cache',
        bytes: 3963617280,
        path: '/home/konard/.cache/pip',
        reason: 'pip download cache',
        blockers: [],
        requiresConfirmation: null,
      },
      {
        rule: 'vscode-extensions-leftover',
        tier: 'moderate',
        kind: 'leftover',
        bytes: 1048576,
        path: '/home/konard/.vscode/extensions',
        reason: "no editor uses 'publisher.ext-1.0.0'",
        blockers: ['editor reappeared'],
        requiresConfirmation: 'removeVscodeExtensions',
      },
    ],
    shared: [
      { path: '/home/konard/.npm', sharedBytes: 512, allocatedBytes: 4096 },
    ],
    integrity:
      'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  };
}

describe('Links Notation report serialization', () => {
  it('renders a report as Links Notation ( ) blocks', () => {
    const text = reportToLino(sampleReport());
    expect(text.startsWith('(\n')).toBe(true);
    expect(text).toContain('  schema "disk-space-saviour/report/1"');
    expect(text).toContain('  host (\n    env "local"');
    expect(text).toContain('  items (\n    (\n      rule "pip-cache"');
    // The digest contains a colon, so the codec quotes it as one string.
    expect(text.endsWith('abcdef"\n)')).toBe(true);
    // Real Links Notation uses ( ) blocks, never the `-:` array marker.
    expect(text).not.toContain('-:');
  });

  it('round-trips a realistic report exactly', () => {
    const report = sampleReport();
    expect(roundTrips(report)).toEqual(asJson(report));
  });

  it('round-trips escaping-sensitive strings', () => {
    const tricky = {
      colon: 'a: b: c',
      singleQuote: "it's here",
      doubleQuote: 'say "hi"',
      newline: 'line1\nline2\nline3',
      tab: 'col1\tcol2',
      backslash: 'C:\\path\\to',
      hash: '# not a comment',
      dollar: '$(whoami) $HOME',
      pad: '  padded  ',
      empty: '',
      unicode: 'héllo → 世界 🦀',
    };
    expect(roundTrips(tricky)).toEqual(tricky);
  });

  it('round-trips keys that need quoting', () => {
    const keyed = {
      'key:with:colons': 1,
      'spaced key': 2,
      '#comment': 'value',
      '': 'empty key',
    };
    expect(roundTrips(keyed)).toEqual(keyed);
  });

  it('round-trips deep nesting', () => {
    let deep = { level: 'bottom', value: 42 };
    for (let i = 0; i < 12; i += 1) {
      deep = { [`level${i}`]: deep };
    }
    expect(roundTrips(deep)).toEqual(deep);
  });

  it('round-trips arrays, nested arrays and empty collections', () => {
    const collections = {
      objects: [{ a: 1 }, { b: [2, [3]] }],
      nestedArrays: [
        [1, 2],
        [3, [4, [5]]],
      ],
      emptyArray: [],
      emptyObject: {},
      mixed: [null, false, 'text', 7],
    };
    expect(roundTrips(collections)).toEqual(collections);
  });

  it('round-trips numbers with JSON types', () => {
    const numbers = {
      zero: 0,
      negative: -42,
      float: 1.5,
      exponent: 1e21,
      big: 9007199254740991,
      small: -0.5,
    };
    expect(roundTrips(numbers)).toEqual(numbers);
  });

  it('round-trips null and booleans', () => {
    const scalars = { nothing: null, yes: true, no: false };
    expect(roundTrips(scalars)).toEqual(scalars);
  });

  it('drops undefined values exactly like --json', () => {
    const withUndefined = {
      a: 1,
      b: undefined,
      nested: { c: undefined, d: 2 },
    };
    expect(roundTrips(withUndefined)).toEqual(asJson(withUndefined));
    expect('b' in roundTrips(withUndefined)).toBe(false);
  });

  it('throws on circular input exactly like JSON.stringify', () => {
    const circular = { name: 'loop' };
    circular.self = circular;
    expect(() => reportToLino(circular)).toThrow();
  });

  it('accepts any JSON-safe value, including root arrays', () => {
    expect(reportToLino({ free: 1 })).toBe('(\n  free 1\n)');
    expect(reportFromLino(reportToLino([1, 2]))).toEqual([1, 2]);
  });

  it('keeps the integrity digest string byte-exact', () => {
    const report = sampleReport();
    const back = roundTrips(report);
    expect(back.integrity).toBe(report.integrity);
  });
});
