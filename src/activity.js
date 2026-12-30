/** The activity window applies even to normally timestamp-free caches.
 * A command can affect unmeasured paths or newly installed versions. Only
 * Docker's build prune carries its own time filter. */
export function ageRestriction(item, options) {
  if (
    !options.enforceAge ||
    !options.staleAgeMs ||
    item.action?.type === 'none'
  ) {
    return null;
  }
  if (item.rule === 'docker-build-cache') {
    const seconds = Number(
      /^until=(\d+)s$/.exec(item.action.argv?.at(-1))?.[1]
    );
    return seconds * 1000 >= options.staleAgeMs
      ? null
      : 'build prune filter is shorter than the requested activity window';
  }
  if (item.action?.type !== 'remove') {
    return 'cannot enforce the requested activity window across this native operation';
  }
  return null;
}

export function unknownAge(usage, options) {
  return options.enforceAge &&
    options.staleAgeMs > 0 &&
    (!usage?.newestMtimeMs || usage.errors || usage.estimated)
    ? 'cannot verify descendant modification times'
    : null;
}

// A plan may strengthen the default window but cannot shorten it or
// grant consent. An explicit cleanup option always takes precedence.
export function inheritWindow(options, report) {
  const saved = report.options;
  if (
    !options.explicitAge &&
    saved?.staleAgeMs > 0 &&
    (saved.explicitAge ||
      (saved.explicitAge === undefined &&
        saved.staleAgeMs > options.staleAgeMs))
  ) {
    return {
      ...options,
      explicitAge: true,
      enforceAge: true,
      staleAgeMs: Math.max(options.staleAgeMs, saved.staleAgeMs),
    };
  }
  return options;
}
