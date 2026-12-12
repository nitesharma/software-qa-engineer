import type { ParsedArgs } from '../cli.js';
import { UsageError } from '../cli.js';
import { installReadOnlyGuard, launchBrowser } from '../lib/browser.js';
import { openRun, type Ctx } from '../lib/run.js';
import { runScan, type Finding, type ScanOutput, type Severity } from '../lib/result.js';
import { readDiscover } from './discover.js';

const MAX_ROUTES = 20;
const EVIL_ORIGIN = 'https://qa-evil.example';
const SESSION_COOKIE = /sess|sid|token|auth/i;
const TIMEOUT_MS = 10_000;

type Req = { method: string; url: string; status?: number };
type Seen = { route: string; url: string; status: number; html: boolean; headers: Headers; cookies: string[] };

/** Routes to check: --routes, else discover's routes and same-origin GET API calls (first 20), else `/`. */
async function pickRoutes(ctx: Ctx, flag: string | undefined, warnings: string[]): Promise<string[]> {
  if (flag) return flag.split(',').map((r) => r.trim()).filter(Boolean);
  const d = await readDiscover(ctx.runDir);
  if (!d) {
    warnings.push('no discover result and no --routes: checking / only');
    return ['/'];
  }
  const base = new URL(ctx.config.baseUrl);
  const out = new Set<string>();
  for (const r of Object.values(d.byRole)) {
    for (const route of r.routes) out.add(route);
    for (const a of r.api) {
      if (a.blocked || a.method !== 'GET') continue;
      const u = new URL(a.url, base);
      if (u.origin === base.origin) out.add(u.pathname + u.search);
    }
  }
  return [...out].slice(0, MAX_ROUTES);
}

async function get(url: string, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
}

/** Cookie name and attribute names only: the value is never kept. */
function parseCookie(raw: string): { name: string; attrs: Set<string> } {
  const [pair, ...rest] = raw.split(';');
  const name = pair.split('=')[0].trim();
  return { name, attrs: new Set(rest.map((a) => a.split('=')[0].trim().toLowerCase())) };
}
const redactCookie = (raw: string) => raw.replace(/^([^=]+)=[^;]*/, '$1=<redacted>');

export async function headersScan(ctx: Ctx, routesFlag?: string): Promise<ScanOutput> {
  const warnings: string[] = [];
  const routes = await pickRoutes(ctx, routesFlag, warnings);
  const https = new URL(ctx.config.baseUrl).protocol === 'https:';
  const seen: Seen[] = [];
  for (const route of routes) {
    const url = new URL(route, ctx.config.baseUrl).href;
    try {
      const res = await get(url);
      await res.arrayBuffer().catch(() => undefined);
      seen.push({
        route, url, status: res.status, headers: res.headers, cookies: res.headers.getSetCookie(),
        html: (res.headers.get('content-type') ?? '').includes('text/html'),
      });
    } catch (e) {
      warnings.push(`could not fetch ${route}: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}`);
    }
  }

  const findings: Finding[] = [];
  let n = 0;
  const add = (f: Omit<Finding, 'id' | 'category' | 'verified'> & { verified?: boolean }) =>
    findings.push({ id: `headers-${++n}`, category: 'security', verified: true, ...f });
  const req = (s: Seen): Req => ({ method: 'GET', url: s.url, status: s.status });

  /** One finding per missing header, listing up to 5 responses that lack it. */
  const missing = (
    title: string, severity: Severity, lacks: (s: Seen) => boolean, pool: Seen[], expected: string, fix: string, header: string,
  ) => {
    const bad = pool.filter(lacks);
    if (!bad.length) return;
    add({
      title, severity, route: bad[0].route,
      steps: [`GET ${bad[0].url}`, `Read the ${header} response header`],
      expected,
      actual: `${bad.length} of ${pool.length} response(s) lack it: ${bad.slice(0, 5).map((s) => s.route).join(', ')}`,
      evidence: { requests: bad.slice(0, 5).map(req), computed: { header } },
      suggestedFix: fix,
      tags: ['security', 'headers'],
    });
  };
  const pages = seen.filter((s) => s.html);
  missing('Missing Content-Security-Policy header', 'P2', (s) => !s.headers.get('content-security-policy'), pages,
    'HTML responses send a Content-Security-Policy', "Send a Content-Security-Policy (start from default-src 'self').", 'Content-Security-Policy');
  missing('Missing X-Content-Type-Options: nosniff', 'P3',
    (s) => (s.headers.get('x-content-type-options') ?? '').toLowerCase() !== 'nosniff', seen,
    'Every response sends X-Content-Type-Options: nosniff', 'Add X-Content-Type-Options: nosniff to all responses.', 'X-Content-Type-Options');
  missing('No clickjacking protection (frame-ancestors or X-Frame-Options)', 'P2',
    (s) => !/frame-ancestors/i.test(s.headers.get('content-security-policy') ?? '') && !s.headers.get('x-frame-options'), pages,
    'HTML responses forbid framing via CSP frame-ancestors or X-Frame-Options',
    "Add frame-ancestors 'none' (or 'self') to the CSP, or X-Frame-Options: DENY.", 'frame-ancestors / X-Frame-Options');
  missing('Missing Referrer-Policy header', 'P3', (s) => !s.headers.get('referrer-policy'), pages,
    'HTML responses send a Referrer-Policy', 'Send Referrer-Policy: strict-origin-when-cross-origin.', 'Referrer-Policy');
  if (https) {
    missing('Missing Strict-Transport-Security header', 'P2', (s) => !s.headers.get('strict-transport-security'), seen,
      'HTTPS responses send Strict-Transport-Security', 'Send Strict-Transport-Security: max-age=31536000; includeSubDomains.', 'Strict-Transport-Security');
  }

  // Cookies: one finding per (cookie name, missing flag).
  const cookieSeen = new Set<string>();
  for (const s of seen) {
    for (const raw of s.cookies) {
      const { name, attrs } = parseCookie(raw);
      if (cookieSeen.has(name)) continue;
      cookieSeen.add(name);
      const shown = redactCookie(raw);
      const cookie = (title: string, severity: Severity, flag: string) => add({
        title, severity, route: s.route,
        steps: [`GET ${s.url}`, `Read the Set-Cookie header for ${name}`],
        expected: `Cookie ${name} is set with ${flag}`,
        actual: `Set-Cookie: ${shown}`,
        evidence: { requests: [req(s)], computed: { cookie: name, setCookie: shown } },
        suggestedFix: `Set the ${flag} attribute on the ${name} cookie.`,
        tags: ['security', 'cookies'],
      });
      if (SESSION_COOKIE.test(name) && !attrs.has('httponly')) cookie(`Session cookie ${name} without HttpOnly`, 'P1', 'HttpOnly');
      if (https && !attrs.has('secure')) cookie(`Cookie ${name} without Secure`, 'P1', 'Secure');
      if (!attrs.has('samesite')) cookie(`Cookie ${name} without SameSite`, 'P2', 'SameSite=Lax (or Strict)');
    }
  }

  // CORS: does any endpoint hand a hostile origin credentialed access?
  for (const s of seen) {
    try {
      const res = await get(s.url, { origin: EVIL_ORIGIN });
      await res.arrayBuffer().catch(() => undefined);
      const acao = res.headers.get('access-control-allow-origin');
      const creds = (res.headers.get('access-control-allow-credentials') ?? '').toLowerCase() === 'true';
      if (acao === EVIL_ORIGIN && creds) {
        add({
          title: 'CORS reflects any Origin with credentials',
          severity: 'P0', route: s.route,
          steps: [`GET ${s.url} with Origin: ${EVIL_ORIGIN}`, 'Read Access-Control-Allow-Origin and Access-Control-Allow-Credentials'],
          expected: 'Unknown origins are not allowed, and never with credentials',
          actual: `Access-Control-Allow-Origin: ${acao}; Access-Control-Allow-Credentials: true`,
          evidence: { requests: [{ method: 'GET', url: s.url, status: res.status }], computed: { origin: EVIL_ORIGIN } },
          suggestedFix: 'Allow only a fixed list of trusted origins; never echo the request Origin when credentials are allowed.',
          tags: ['security', 'cors'],
        });
      }
    } catch (e) {
      warnings.push(`CORS probe failed for ${s.route}: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}`);
    }
  }

  if (https && pages.length) await mixedContent(ctx, pages, add, warnings);
  return { findings, data: { checked: seen.map((s) => s.route), warnings } };
}

/** Loads each HTTPS page read-only and reports http:// subresources (blocked or loaded). */
async function mixedContent(
  ctx: Ctx, pages: Seen[], add: (f: Omit<Finding, 'id' | 'category' | 'verified'>) => void, warnings: string[],
): Promise<void> {
  const browser = await launchBrowser();
  try {
    const context = await browser.newContext();
    await installReadOnlyGuard(context, ctx.config);
    for (const s of pages) {
      const page = await context.newPage();
      const insecure = new Set<string>();
      page.on('request', (r) => { if (r.url().startsWith('http://')) insecure.add(r.url()); });
      page.on('console', (m) => {
        const u = /Mixed Content:.*?'(http:\/\/[^']+)'/.exec(m.text())?.[1];
        if (u) insecure.add(u);
      });
      try {
        await page.goto(s.url, { waitUntil: 'load', timeout: TIMEOUT_MS });
      } catch (e) {
        warnings.push(`mixed-content check could not load ${s.route}: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}`);
      } finally {
        await page.close();
      }
      if (insecure.size) {
        const list = [...insecure].map((u) => u.split('?')[0]);
        add({
          title: 'Mixed content: http:// resources on an https page', severity: 'P2', route: s.route,
          steps: [`Open ${s.url}`, 'Watch subresource requests'],
          expected: 'Every subresource loads over https',
          actual: `${list.length} http:// resource(s): ${list.slice(0, 5).join(', ')}`,
          evidence: { requests: list.slice(0, 5).map((url) => ({ method: 'GET', url })) },
          suggestedFix: 'Load these resources over https (or protocol-relative to the page).',
          tags: ['security', 'mixed-content'],
        });
      }
    }
    await context.close();
  } finally {
    await browser.close();
  }
}

export async function run(args: ParsedArgs): Promise<void> {
  if (!args.run) throw new UsageError('--run <id> is required');
  const ctx = await openRun(args.project, args.run);
  const routes = typeof args.flags.routes === 'string' ? args.flags.routes : undefined;
  const result = await runScan('headers', ctx, (c) => headersScan(c, routes));
  const d = result.data as { checked: string[]; warnings: string[] } | undefined;
  console.log(JSON.stringify({
    status: result.status,
    ...(result.error ? { error: result.error } : {}),
    checked: d?.checked.length ?? 0,
    findings: result.findings.length,
    warnings: d?.warnings ?? [],
  }));
}
