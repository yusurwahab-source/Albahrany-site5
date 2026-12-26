// Cloudflare Containers: the independent fallback (D-028). Documented, not built; its row in
// exec_runtimes stays disabled. What it would take: docs/streams/execution.md.
const notBuilt = async () => { throw new Error('the Cloudflare Containers runtime is not built yet'); };

export const cloudflareContainers = { networks: [], secrets: [], start: notBuilt, poll: notBuilt, stop: notBuilt, artifacts: notBuilt, close: notBuilt };
