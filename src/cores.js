/**
 * Physical CPU core detection for sizing the background worker pool.
 *
 * Logical threads (SMT/hyper-threading) share one core's execution units,
 * so the pool is sized to physical cores by default; `--jobs` overrides.
 * Detection is best effort per platform and always falls back to the
 * operating system's answer.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import os from 'node:os';

function positiveInt(text) {
  const value = Number.parseInt(String(text).trim(), 10);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function fallbackCores() {
  return os.availableParallelism?.() ?? os.cpus().length;
}

/**
 * Counts unique `(physical id, core id)` pairs in a Linux `/proc/cpuinfo`.
 * Returns 0 when the file has no such pairs (for example on many ARM
 * boards), so the caller can fall back.
 * @param {string} text
 * @returns {number}
 */
export function linuxCoreCount(text) {
  const pairs = new Set();
  let physicalId = null;
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    const separator = line.indexOf(':');
    if (separator === -1) {
      continue;
    }
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (key === 'physical id') {
      physicalId = value;
    } else if (key === 'core id') {
      pairs.add(`${physicalId ?? '?'}:${value}`);
    }
  }
  return pairs.size;
}

function detectCores({ platform, readCpuInfo, run }) {
  if (platform === 'linux') {
    const text = (
      readCpuInfo ?? (() => readFileSync('/proc/cpuinfo', 'utf8'))
    )();
    return linuxCoreCount(text);
  }
  if (platform === 'darwin') {
    const output = (run ?? execFileSync)('sysctl', ['-n', 'hw.physicalcpu'], {
      encoding: 'utf8',
    });
    return positiveInt(output);
  }
  if (platform === 'win32') {
    const output = (run ?? execFileSync)(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '(Get-CimInstance -ClassName Win32_Processor | Measure-Object -Property NumberOfCores -Sum).Sum',
      ],
      { encoding: 'utf8' }
    );
    return positiveInt(output);
  }
  return 0;
}

let detected;

/**
 * The number of physical CPU cores, or the OS parallelism when detection
 * is not possible. Dependency injection keeps the platform branches
 * testable; calling without dependencies caches the first answer.
 * @param {{platform?: string, readCpuInfo?: Function, run?: Function}} [deps]
 * @returns {number} at least 1
 */
export function realCoreCount(deps = {}) {
  const injected = Object.keys(deps).length > 0;
  if (!injected && detected !== undefined) {
    return detected;
  }
  let count;
  try {
    count = detectCores(deps);
  } catch {
    count = 0;
  }
  if (count <= 0) {
    count = fallbackCores();
  }
  count = Math.max(1, Math.trunc(count));
  if (!injected) {
    detected = count;
  }
  return count;
}
