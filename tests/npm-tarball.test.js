import assert from 'node:assert/strict';
import { describe, it } from 'test-anywhere';
import {
  validatePackReport,
  checkNpmTarballSize,
  MAX_TARBALL_BYTES,
} from '../scripts/check-npm-tarball-size.mjs';
const pack = (size = 1) => [
  {
    name: 'fixture',
    size,
    files: [
      { path: 'small.js', size: 1 },
      { path: 'binary', size: 200 },
    ],
  },
];
describe('npm tarball size and permanent failures', () => {
  it('accepts the boundary and reports compressed size and largest unpacked files', () => {
    validatePackReport(pack(MAX_TARBALL_BYTES));
    assert.throws(
      () => validatePackReport(pack(MAX_TARBALL_BYTES + 1)),
      /Largest files: "binary" \(200 bytes unpacked\), "small.js"/
    );
  });
  it('accepts an npm 12 name-keyed report and rejects oversize files in it', () => {
    const [report] = pack(MAX_TARBALL_BYTES);
    assert.deepEqual(validatePackReport({ example: report }), [report]);
    assert.throws(
      () =>
        validatePackReport({
          example: { ...report, size: MAX_TARBALL_BYTES + 1 },
        }),
      /exceeds budget/
    );
  });
  for (const report of [
    null,
    [],
    [{}],
    pack(-1),
    pack(NaN),
    [{ ...pack()[0], files: [] }],
  ]) {
    it(`rejects missing or invalid npm evidence ${JSON.stringify(report)}`, () =>
      assert.throws(() => validatePackReport(report)));
  }
  it('uses npm dry-run without creating a tarball and honors package cwd', () => {
    checkNpmTarballSize({
      cwd: 'js',
      run: (command, args, options) => {
        assert.equal(command, 'npm');
        assert.deepEqual(args, ['pack', '--dry-run', '--json']);
        assert.equal(options.cwd, 'js');
        return JSON.stringify(pack());
      },
    });
  });
});
