import { it, expect } from 'test-anywhere';
import { scanSystem } from '../src/scanners/system.js';

it('reports an unavailable Homebrew estimate without starting brew', async () => {
  const env = {
    isRoot: async () => false,
    which: async (tool) => tool === 'brew',
    run: () => {
      throw new Error('system scans must leave the cold cache untouched');
    },
  };
  const items = await scanSystem({ env });
  expect(items.length).toBe(0);
  expect(env.scanNotes.join()).toContain('estimate unavailable');
});
