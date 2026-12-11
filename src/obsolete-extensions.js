/**
 * Obsolete extension versions that VS Code-family editors mark in `.obsolete`.
 *
 * The editor writes a JSON object mapping an extension directory to `true`
 * when it deactivates that version and keeps the files for a later cleanup.
 * Directories listed there are safe to remove while the editor runs: it never
 * loads them and can download them again.
 */

/** Entries in the `.obsolete` marker of one extension root. */
export async function readObsoleteMarker(env, root) {
  const text = await env.readText(env.path.join(root, '.obsolete'));
  if (!text) {
    return [];
  }
  let entries;
  try {
    entries = JSON.parse(text);
  } catch {
    return [];
  }
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
    return [];
  }
  return Object.entries(entries)
    .filter(([, value]) => Boolean(value))
    .map(([name]) =>
      env.path.isAbsolute(name)
        ? env.path.normalize(name)
        : env.path.normalize(env.path.join(root, name))
    );
}

/** Existing directories listed as obsolete in any of `roots`. */
export async function obsoleteExtensionPaths(env, roots) {
  const paths = [];
  for (const root of roots) {
    for (const target of await readObsoleteMarker(env, root)) {
      if ((await env.stat(target))?.type === 'dir') {
        paths.push(target);
      }
    }
  }
  return paths;
}

/** Whether `target` is still listed in the `.obsolete` marker beside it. */
export async function isMarkedObsolete(env, target) {
  const root = env.path.dirname(target);
  return (await readObsoleteMarker(env, root)).includes(
    env.path.normalize(target)
  );
}
