// The "related articles" block on service pages is kept in the Workers cache for a few minutes.
// After any change to the articles (save, publish, unpublish, delete) the dashboard clears it, so a
// withdrawn article disappears at once. The Workers cache is per Cloudflare data centre: this clears the
// copy in the data centre that served the dashboard; any other copy expires by itself within TTL seconds.
import { LANGS, SERVICES } from '../generated/site.js';

export const RELATED_TTL = 300;

export function relatedCacheKey(lang, service) {
  return new Request('https://cache.internal/related/' + lang + '/' + service);
}

export async function purgeRelatedCache() {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  if (!cache) return;
  const jobs = [];
  for (const lang of LANGS) for (const s of SERVICES) jobs.push(cache.delete(relatedCacheKey(lang, s.key)));
  await Promise.allSettled(jobs);
}
