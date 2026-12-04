"""Run the new regression tests against a previous revision, restoring source.

Usage: python3 experiments/issue-62/verify-regressions.py [baseline-ref]
Run sequentially with other checks: this temporarily replaces source files.
Logs remain in experiments/issue-62/before-fix.log (ignored by Git).
"""
import subprocess
import sys
from pathlib import Path

baseline = sys.argv[1] if len(sys.argv) > 1 else '8643821'
files = ['src/clean.js', 'src/report.js', 'src/scan.js', 'src/usage.js',
         'src/scanners/app-clones.js', 'src/scanners/global.js']
original = {name: Path(name).read_bytes() for name in files}
try:
    for name in files:
        Path(name).write_bytes(subprocess.check_output(['git', 'show', f'{baseline}:{name}']))
    with Path('experiments/issue-62/before-fix.log').open('w') as log:
        result = subprocess.run(['bun', 'test', '--timeout', '30000',
                                 'tests/app-clones.test.js',
                                 'tests/cleanup-accounting.test.js'],
                                stdout=log, stderr=subprocess.STDOUT)
    if result.returncode == 0:
        raise SystemExit('Expected the regression tests to fail on the baseline')
    print('Baseline regressions reproduced; see experiments/issue-62/before-fix.log')
finally:
    for name, contents in original.items():
        Path(name).write_bytes(contents)
