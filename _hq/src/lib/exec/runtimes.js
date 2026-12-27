// Runtimes (where a heavy job runs) behind one contract. A runtime does the work; it is never
// trusted with the limits, which live in index.js.
//
//   networks: which network modes it can really enforce, out of 'none' | 'hosts' | 'open'
//   secrets:  names of the Worker secrets it needs; it receives those and nothing else from env
//   start(job, ctx)            -> ref (JSON: its own ids). job = { id, goal, files, skills, budgetUsd, maxMinutes, network, model },
//                                 each file { name, mime, bytes, read() -> Uint8Array };
//                                 each skill { name, version, instructions, file }: give the agent the file and the
//                                 instructions, with {package} replaced by the file's path
//   poll(ref, cursor, ctx)     -> { state: 'running' | 'ended' | 'failed', outcome?: 'budget', error?, summary?,
//                                   progress: [text], usd: total so far or null when unknown, cursor }
//   stop(ref, ctx)             -> asks it to stop; safe to repeat
//   artifacts(ref, ctx)        -> [{ remoteId, name, mime, bytes, read() }], also for unfinished work
//   close(ref, ctx)            -> deletes the runtime's own copies of the job's data; safe to repeat
// ctx = { secrets, refs: { get(key), set(key, value) } }  (refs: ids of long-lived objects it reuses)
import { managedAgents } from './managed-agents.js';
import { cloudflareContainers } from './containers.js';

export const runtimes = {
  claude_managed_agents: managedAgents,
  cloudflare_containers: cloudflareContainers,
};
