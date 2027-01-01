// Docker documents background downloads, but no point at which a delta
// becomes disposable. Even an installed target build may need rollback.
export async function updateBlocker(env, item) {
  if (
    item.rule === 'docker-desktop-update-images' &&
    /\.delta$/i.test(item.path)
  ) {
    return 'Docker Desktop delta retained: pending update or rollback use cannot be ruled out';
  }
  if (
    item.rule === 'docker-desktop-update-downloads' &&
    (await env.exists(
      env.path.join(item.path, 'Docker.app/Contents/Info.plist')
    ))
  ) {
    return 'staged Docker Desktop update: installation or rollback may still need this bundle';
  }
  return null;
}
