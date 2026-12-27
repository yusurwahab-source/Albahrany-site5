// A scripted runtime for tests and local development. It follows the same contract as a real one
// but runs nothing. Each poll plays the next step: { text, usd (total so far), files, repeat, fail }.
// attempts = [steps, steps, ...] scripts each start separately; the last one repeats.
export function createMockRuntime({ steps, attempts = [steps], ignoreStop = false }) {
  const jobs = new Map();
  const mock = {
    networks: ['none', 'hosts', 'open'],
    secrets: [],
    started: [], stopped: [], closed: [],
    async start(job, ctx) {
      const contents = [];
      for (const f of job.files) contents.push(new TextDecoder().decode(await f.read()));
      const nth = mock.started.filter((s) => s.job.id === job.id).length;
      mock.started.push({ job, ctx, contents });
      const id = 'mock_' + job.id + (nth ? '_' + (nth + 1) : '');
      jobs.set(id, { files: new Map(), usd: 0, stopped: false, steps: attempts[Math.min(nth, attempts.length - 1)] });
      return { id };
    },
    async poll(ref, cursor) {
      const j = jobs.get(ref.id);
      const i = cursor || 0;
      const steps = j.steps;
      if (j.stopped && !ignoreStop) return { state: 'ended', progress: [], usd: j.usd, cursor: i };
      const step = steps[Math.min(i, steps.length - 1)];
      j.usd = step.usd;
      for (const f of step.files || []) j.files.set(f.name, f.content);
      if (step.fail) return { state: 'failed', error: step.fail, progress: [step.text], usd: step.usd, cursor: i };
      const last = i >= steps.length - 1 && !step.repeat;
      return { state: last ? 'ended' : 'running', progress: [step.text], usd: step.usd, cursor: step.repeat ? i : i + 1, summary: last ? step.text : undefined };
    },
    async stop(ref) { jobs.get(ref.id).stopped = true; mock.stopped.push(ref.id); },
    async artifacts(ref) {
      return [...jobs.get(ref.id).files].map(([name, content]) => {
        const bytes = new TextEncoder().encode(content);
        return { remoteId: name, name, mime: 'text/plain', bytes: bytes.length, read: async () => bytes };
      });
    },
    async close(ref) { mock.closed.push(ref.id); },
  };
  return mock;
}
