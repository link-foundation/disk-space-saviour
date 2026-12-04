/**
 * Capacity observations, separate from per-item attribution. statfs/df includes
 * concurrent writers, snapshots and deferred filesystem reclamation. Never sum
 * observations across containers: their filesystems can share host storage.
 */
export class DiskObservations {
  constructor(prior = []) {
    this.records = prior;
    this.adapters = new Map();
  }

  async before(env, item = {}) {
    for (const target of observationPaths(env, item)) {
      try {
        const device = (await env.deviceId?.(target)) ?? null;
        let record = this.records.find(
          (entry) =>
            entry.env === env.id &&
            (device === null ? entry.path === target : entry.device === device)
        );
        if (!record) {
          const diskBefore = await env.diskUsage?.(target);
          if (!diskBefore) {
            continue;
          }
          record = {
            env: env.id,
            label: env.label,
            path: target,
            device,
            diskBefore,
            entryIds: [],
          };
          this.records.push(record);
        }
        if (item.id && !record.entryIds.includes(item.id)) {
          record.entryIds.push(item.id);
        }
        this.adapters.set(record, env);
      } catch {
        // Capacity telemetry is optional; a failed probe must not block cleanup.
      }
    }
  }

  async finish(entries, resolveEnv) {
    for (const record of this.records) {
      resetObservation(record);
      let env;
      try {
        env = this.adapters.get(record) ?? resolveEnv?.(record.env);
      } catch {
        continue;
      }
      if (!env) {
        continue;
      }
      await this.after(record, env);
      this.attribute(record, entries);
    }
    return this.records;
  }

  async after(record, env) {
    // The selected path may have been deleted. Climb only on the same device.
    for (let target = record.path; ; target = env.path.dirname(target)) {
      try {
        const device = (await env.deviceId?.(target)) ?? null;
        if (
          record.device !== null &&
          device !== null &&
          device !== record.device
        ) {
          break;
        }
        const after = await env.diskUsage?.(target);
        if (after) {
          record.diskAfter = after;
          record.freeBytesDelta = after.free - record.diskBefore.free;
          break;
        }
      } catch {
        // A disappearing path is expected after a deletion.
      }
      if (env.path.dirname(target) === target) {
        break;
      }
    }
  }

  attribute(record, entries) {
    // An item spanning devices has no reliable per-volume attribution.
    const assigned = entries.filter((entry) =>
      record.entryIds.includes(entry.id)
    );
    const unique = assigned.every(
      (entry) =>
        this.records.filter((other) => other.entryIds.includes(entry.id))
          .length === 1
    );
    if (unique) {
      record.attributedBytes = assigned.reduce(
        (sum, entry) => sum + entry.freedBytes,
        0
      );
      record.freedEstimated = assigned.some((entry) => entry.freedEstimated);
      const difference = Math.abs(
        record.attributedBytes - record.freeBytesDelta
      );
      record.materialDifference =
        Number.isFinite(difference) &&
        difference > Math.max(16 * 1024 * 1024, record.attributedBytes * 0.1);
    }
  }
}

function observationPaths(env, item) {
  return item.action?.volume
    ? [item.action.volume]
    : item.paths?.length
      ? item.paths
      : item.action?.measure?.length
        ? item.action.measure
        : [env.currentHome ?? '/'];
}

function resetObservation(record) {
  // Streamed cleanup retains its first baseline, but only the latest result.
  for (const field of [
    'diskAfter',
    'freeBytesDelta',
    'attributedBytes',
    'freedEstimated',
    'materialDifference',
  ]) {
    delete record[field];
  }
}
