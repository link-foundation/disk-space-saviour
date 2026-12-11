/**
 * Whether a local VS Code installation still uses `~/.vscode/extensions`.
 *
 * Cursor, Windsurf, VSCodium and the remote server each keep their own
 * extension root, so only the stable VS Code app and CLI count here. A
 * dangling `code` symlink does not: `which` only returns executables.
 */

const COMMANDS = ['code'];

const SYSTEM_MARKERS = [
  '/usr/share/code',
  '/usr/share/code-insiders',
  '/opt/visual-studio-code',
  '/opt/visual-studio-code-insiders',
  '/snap/code/current',
  '/var/lib/flatpak/app/com.visualstudio.code',
  '/Applications/Visual Studio Code.app',
  '/Applications/Visual Studio Code - Insiders.app',
];

const HOME_MARKERS = [
  '~/.var/app/com.visualstudio.code',
  '~/Applications/Visual Studio Code.app',
  '~/Applications/Visual Studio Code - Insiders.app',
];

/** @param {string} pattern @param {string} home */
function expand(pattern, home) {
  return pattern.startsWith('~/') ? `${home}${pattern.slice(1)}` : pattern;
}

/**
 * @param {object} env environment adapter with `which` and `exists`
 * @param {string} home
 * @returns {Promise<boolean>}
 */
export async function vscodeUsesExtensions(env, home) {
  for (const command of COMMANDS) {
    if (await env.which?.(command)) {
      return true;
    }
  }
  const markers = [
    ...SYSTEM_MARKERS,
    ...HOME_MARKERS.map((pattern) => expand(pattern, home)),
  ];
  for (const marker of markers) {
    if (await env.exists(marker)) {
      return true;
    }
  }
  return false;
}
