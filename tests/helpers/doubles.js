/**
 * Shared CLI test doubles: a terminal that records output and answers
 * questions, and a library double that records calls and returns a canned
 * report and audits.
 */

/**
 * Terminal double: records output and answers questions from `answers`.
 */
export function fakeIo({ interactive = false, answers = [] } = {}) {
  const io = {
    out: [],
    err: [],
    questions: [],
    interactive,
    stdout: (text) => io.out.push(text),
    stderr: (text) => io.err.push(text),
    ask: (question) => {
      io.questions.push(question);
      return Promise.resolve(answers.shift() ?? '');
    },
  };
  return io;
}

export const REPORT = {
  createdAt: '2026-01-01T00:00:00.000Z',
  durationMs: 1,
  totals: {},
  environments: [{ id: 'host' }],
  errors: [],
  items: [],
};

/**
 * Library double that records every call and returns audits built from
 * `status` and `goalMet`. `usageReport` is what `usage` resolves to.
 */
export function fakeApi({
  status = 'planned',
  goalMet = true,
  usageReport = null,
} = {}) {
  const calls = [];
  const audit = (options) => ({
    command: 'clean',
    dryRun: Boolean(options.dryRun),
    goalMet,
    entries: [{ id: 'plan-item', status: options.dryRun ? 'planned' : status }],
    environments: [],
  });
  return {
    calls,
    scan: (options) => {
      calls.push(['scan', options]);
      return Promise.resolve(REPORT);
    },
    usage: (options) => {
      calls.push(['usage', options]);
      return Promise.resolve(usageReport);
    },
    clean: (report, options) => {
      calls.push(['clean', options]);
      return Promise.resolve(audit(options));
    },
    emergency: (options) => {
      calls.push(['emergency', options]);
      return Promise.resolve(audit(options));
    },
    view: (report, options) => {
      calls.push(['view', { report, options }]);
      return Promise.resolve({
        url: 'http://127.0.0.1:4873/',
        reused: false,
        demo: Boolean(options.demo),
        close: () => Promise.resolve(),
      });
    },
  };
}
