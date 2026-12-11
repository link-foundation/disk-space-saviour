/**
 * Shell startup hooks that package managers add to shell config files:
 * PATH lines and `shellenv`/`shellhook` eval lines (#82). When a manager
 * installation is removed with `--clean-shell-config`, these lines are
 * deleted from the config files, with a backup of each file written first;
 * `--dry-run` previews the exact lines before anything is touched.
 */

export const SHELL_CONFIG_FILES = [
  '~/.bashrc',
  '~/.profile',
  '~/.bash_profile',
  '~/.zshrc',
  '~/.config/fish/config.fish',
];

export const SHELL_HOOK_PATTERNS = {
  pixi: [/\.pixi\/bin/, /PIXI_HOME/, /pixi shellhook/],
  homebrew: [
    /brew shellenv/,
    /HOMEBREW_(PREFIX|CACHE|LOGS)/,
    /\.linuxbrew/,
    /\/opt\/homebrew/,
    /\/usr\/local\/Homebrew/,
  ],
};

/**
 * The config file paths of one home directory.
 * @param {string} home
 * @param {object} pathApi path module of the environment
 */
function configFilePaths(home, pathApi) {
  return SHELL_CONFIG_FILES.map((pattern) =>
    pathApi.join(home, pattern.slice(2))
  );
}

/** Whether a line was added by the manager. */
function hookLine(line, patterns) {
  return patterns.some((pattern) => pattern.test(line));
}

async function readLines(file, readText) {
  const text = await readText(file).catch(() => null);
  if (text === null) {
    return null;
  }
  return { text, lines: text.split('\n') };
}

/**
 * The lines the manager added to the shell config files, one entry per
 * matching line with its 1-based line number, so a dry run can show the
 * user exactly what removal would delete.
 * @param {string} manager key of SHELL_HOOK_PATTERNS
 * @param {object} deps `{home, pathApi, readText}`
 * @returns {Promise<Array<{file: string, lineNumber: number, text: string}>>}
 */
export async function shellHookLines(manager, deps) {
  const { home, pathApi, readText } = deps;
  const patterns = SHELL_HOOK_PATTERNS[manager] ?? [];
  const found = [];
  for (const file of configFilePaths(home, pathApi)) {
    const content = await readLines(file, readText);
    if (!content) {
      continue;
    }
    content.lines.forEach((line, index) => {
      if (hookLine(line, patterns)) {
        found.push({ file, lineNumber: index + 1, text: line });
      }
    });
  }
  return found;
}

/**
 * Deletes the manager's lines from the shell config files. `backupFor`
 * saves the original content of each file first and returns the backup
 * path; the file is rewritten only after its backup exists.
 * @param {string} manager key of SHELL_HOOK_PATTERNS
 * @param {object} deps `{home, pathApi, readText, writeText, backupFor}`
 * @returns {Promise<Array<{file: string, backup: string, removed: number}>>}
 */
export async function cleanShellHooks(manager, deps) {
  const { home, pathApi, readText, writeText, backupFor } = deps;
  const patterns = SHELL_HOOK_PATTERNS[manager] ?? [];
  const edits = [];
  for (const file of configFilePaths(home, pathApi)) {
    const content = await readLines(file, readText);
    if (!content) {
      continue;
    }
    const keep = content.lines.filter((line) => !hookLine(line, patterns));
    if (keep.length === content.lines.length) {
      continue;
    }
    const backup = await backupFor(file);
    await writeText(file, keep.join('\n'));
    edits.push({ file, backup, removed: content.lines.length - keep.length });
  }
  return edits;
}
