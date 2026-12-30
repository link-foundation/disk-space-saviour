import { expect } from 'test-anywhere';
import { LocalEnv } from '../src/env/local.js';
import { environmentScope } from '../src/env/scope.js';
import { runProcess } from '../src/exec.js';
import { itUnless, sandboxed } from './helpers/skip.js';

function observedSignal() {
  const controller = new AbortController();
  const { signal } = controller;
  let count = 0;
  let peak = 0;
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  signal.addEventListener = (...args) => {
    peak = Math.max(peak, ++count);
    add(...args);
  };
  signal.removeEventListener = (...args) => {
    count--;
    remove(...args);
  };
  return { controller, signal, counts: () => [count, peak] };
}

itUnless(sandboxed || process.platform === 'win32')(
  'shares and releases cancellation across 12 concurrent quickUsage calls',
  async () => {
    const env = new LocalEnv();
    env.stat = async () => ({ type: 'file' });
    const { signal, counts } = observedSignal();
    const sizes = await environmentScope(env, signal, () =>
      Promise.all(
        Array.from({ length: 12 }, () => env.quickUsage('package.json'))
      )
    );
    expect(sizes.every((size) => size.bytes > 0)).toBe(true);
    expect(counts()).toEqual([0, 1]);
  }
);

itUnless(sandboxed)(
  'detaches timed-out and cancelled processes and cancels every subscriber',
  async () => {
    const { controller, signal, counts } = observedSignal();
    const run = (timeoutMs) =>
      runProcess([process.execPath, '-e', 'setTimeout(()=>{},5000)'], {
        signal,
        timeoutMs,
      });
    const pending = [run(3000), run(3000)];
    expect((await run(5)).code).toBe(124);
    expect(counts()).toEqual([1, 1]);
    controller.abort();
    expect((await Promise.all(pending)).map((r) => r.code)).toEqual([130, 130]);
    expect(counts()).toEqual([0, 1]);
  }
);
