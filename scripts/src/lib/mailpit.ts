export type MailMessage = { id: string; html: string; text: string };

const POLL_MS = 500;
const TIMEOUT_MS = 15_000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(5_000) });
  if (!res.ok) throw new Error(`Mailpit returned HTTP ${res.status} for ${new URL(url).pathname}`);
  return res.json();
}

/**
 * Polls the Mailpit HTTP API (`/api/v1/messages`, `/api/v1/message/{ID}`) every 500ms for up to 15s and returns
 * the newest message addressed to `to` that was created at or after `sinceMs`, or null on timeout.
 * Transient fetch errors are retried until the deadline.
 */
export async function latestMessageTo(
  mailpitUrl: string,
  to: string,
  sinceMs: number,
  timeoutMs = TIMEOUT_MS,
  intervalMs = POLL_MS,
): Promise<MailMessage | null> {
  const base = mailpitUrl.replace(/\/+$/, '');
  const want = to.trim().toLowerCase();
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const list = await getJson(`${base}/api/v1/messages`);
      const hits = ((list?.messages ?? []) as { ID: string; To?: { Address: string }[]; Created: string }[])
        .filter((m) => (m.To ?? []).some((t) => t.Address?.toLowerCase() === want) && Date.parse(m.Created) >= sinceMs)
        .sort((a, b) => Date.parse(b.Created) - Date.parse(a.Created));
      if (hits.length) {
        const full = await getJson(`${base}/api/v1/message/${encodeURIComponent(hits[0].ID)}`);
        return { id: hits[0].ID, html: String(full.HTML ?? ''), text: String(full.Text ?? '') };
      }
    } catch { /* Mailpit not reachable yet; keep polling until the deadline */ }
    if (Date.now() + intervalMs > deadline) return null;
    await sleep(intervalMs);
  }
}

/** First http(s) link in the email HTML, resolved against `baseUrl`, or null. */
export function extractFirstLink(html: string, baseUrl: string): string | null {
  const re = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const href = (m[1] ?? m[2] ?? '').replace(/&amp;/g, '&').trim();
    try {
      const u = new URL(href, baseUrl);
      if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
    } catch { /* not a URL */ }
  }
  return null;
}
