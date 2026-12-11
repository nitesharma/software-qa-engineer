import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page, Request, Response } from 'playwright';
import type { ParsedArgs } from '../cli.js';
import { launchBrowser, sessionFor, SessionError } from '../lib/browser.js';
import { openRun, type Ctx } from '../lib/run.js';
import { runScan, type ScanResult } from '../lib/result.js';

export type FormInfo = {
  route: string;
  selector: string;
  action: string | null;
  method: string;
  inForm: boolean;
  fields: { name: string | null; label: string | null; type: string; required: boolean; autocomplete: string | null }[];
};

/** `blocked` marks a mutation (non-GET/HEAD) that discover aborted instead of sending; status is 0. bytes is -1 when the body never finished. */
export type ApiCall = { method: string; url: string; status: number; ms: number; bytes: number; blocked?: boolean };

export type DiscoverData = {
  byRole: Record<string, { routes: string[]; forms: FormInfo[]; api: ApiCall[] }>;
  warnings: string[];
};

const ANONYMOUS = 'anonymous';
const MIN_ROUTES = 3;
const MAX_BUTTON_CLICKS = 5;
const MAX_BUTTONS_SCANNED = 20;
const NAV_TIMEOUT_MS = 15_000;
const URL_CHANGE_TIMEOUT_MS = 1_000;
const BODY_TIMEOUT_MS = 2_000;
const UNSAFE_BUTTON = /log ?out|sign ?out|delete|remove/i;

/** `pathname + '?' + sorted query keys`: the dedupe key for a URL. */
export function routeKey(u: URL): string {
  return `${u.pathname}?${[...new Set(u.searchParams.keys())].sort().join('&')}`;
}

function isExcluded(pathname: string, exclude: string[]): boolean {
  return exclude.some((p) => pathname === p || pathname.startsWith(p));
}

// Evaluated as strings so no bundler helper (e.g. esbuild's __name) leaks into the page.
const LINKS_SCRIPT = `Array.from(document.querySelectorAll('a[href]')).map((a) => a.href)`;

const FORMS_SCRIPT = `(() => {
  const labelFor = (el) => {
    const aria = el.getAttribute('aria-label');
    if (aria) return aria.trim();
    if (el.id) {
      const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (l) return l.textContent.trim();
    }
    const wrap = el.closest('label');
    if (wrap) return wrap.textContent.trim();
    return el.getAttribute('placeholder');
  };
  const fieldOf = (el) => ({
    name: el.getAttribute('name'),
    label: labelFor(el) || null,
    type: el.tagName === 'SELECT' ? 'select' : el.tagName === 'TEXTAREA' ? 'textarea' : (el.getAttribute('type') || 'text').toLowerCase(),
    required: el.required === true,
    autocomplete: el.getAttribute('autocomplete'),
  });
  const SKIP = ['hidden', 'submit', 'button', 'reset', 'image'];
  const fieldsIn = (root) => Array.from(root.querySelectorAll('input, select, textarea')).filter((e) => !SKIP.includes(e.type));
  const out = [];
  Array.from(document.querySelectorAll('form')).forEach((form, i) => {
    const fields = fieldsIn(form).map(fieldOf);
    if (!fields.length) return;
    const selector = form.id ? 'form#' + CSS.escape(form.id) : 'form >> nth=' + i;
    out.push({ selector, action: form.getAttribute('action'), method: (form.getAttribute('method') || 'get').toUpperCase(), inForm: true, fields });
  });
  const loose = fieldsIn(document).filter((e) => !e.closest('form')).map(fieldOf);
  if (loose.length) out.push({ selector: 'body', action: null, method: 'GET', inForm: false, fields: loose });
  return out;
})()`;

/** Visible-text/label of button i, or null when it must not be clicked (in a form, or destructive-looking). */
const buttonProbe = (i: number) => `(() => {
  const b = document.querySelectorAll('button:not([type=submit])')[${i}];
  if (!b) return null;
  if (b.closest('form')) return { clickable: false };
  const text = [b.textContent, b.getAttribute('aria-label'), b.getAttribute('title'), b.getAttribute('data-testid'), b.id].join(' ');
  return { clickable: !${UNSAFE_BUTTON}.test(text) };
})()`;

type RoleData = DiscoverData['byRole'][string];

const firstLine = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split('\n')[0];

/** Resolves with the body length, or -1 if the body does not finish in time (long-poll, streaming). */
async function bodyLength(res: Response): Promise<number> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<number>((r) => { timer = setTimeout(() => r(-1), BODY_TIMEOUT_MS); });
  try {
    return await Promise.race([res.body().then((b) => b.length, () => -1), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function crawlRole(ctx: Ctx, context: BrowserContext, warnings: string[]): Promise<RoleData> {
  const base = new URL(ctx.config.baseUrl);
  const { maxPages, exclude } = ctx.config.crawl;
  const routes: string[] = [];
  const seen = new Set<string>();
  const forms: FormInfo[] = [];
  const formKeys = new Set<string>();
  const api: ApiCall[] = [];
  const pending: Promise<void>[] = [];
  const started = new WeakMap<Request, number>();

  // Read-only guard: never send a mutation, never navigate to an excluded or other-origin URL.
  await context.route('**/*', async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    const method = req.method();
    if (method !== 'GET' && method !== 'HEAD') {
      if (u.origin === base.origin) api.push({ method, url: u.pathname + u.search, status: 0, ms: 0, bytes: 0, blocked: true });
      await route.abort('blockedbyclient');
      return;
    }
    if (req.isNavigationRequest() && (u.origin !== base.origin || isExcluded(u.pathname, exclude))) {
      await route.abort('blockedbyclient');
      return;
    }
    await route.continue();
  });

  const page = await context.newPage();
  page.setDefaultNavigationTimeout(NAV_TIMEOUT_MS);
  page.on('request', (r) => started.set(r, Date.now()));
  page.on('response', (res: Response) => {
    const req = res.request();
    if (req.resourceType() !== 'fetch' && req.resourceType() !== 'xhr') return;
    const u = new URL(res.url());
    if (u.origin !== base.origin) return;
    const ms = Date.now() - (started.get(req) ?? Date.now());
    pending.push(
      bodyLength(res).then((bytes) => {
        api.push({ method: req.method(), url: u.pathname + u.search, status: res.status(), ms, bytes });
      }),
    );
  });

  /** Records the page's current URL as a route when it is new, in scope and under the cap. Returns whether it was new. */
  const record = (raw: string): boolean => {
    let u: URL;
    try { u = new URL(raw); } catch { return false; }
    if (u.origin !== base.origin || isExcluded(u.pathname, exclude)) return false;
    const key = routeKey(u);
    if (seen.has(key) || routes.length >= maxPages) return false;
    seen.add(key);
    routes.push(u.pathname + u.search);
    return true;
  };

  const collectForms = async (route: string, p: Page) => {
    const found = (await p.evaluate(FORMS_SCRIPT)) as Omit<FormInfo, 'route'>[];
    for (const f of found) {
      const k = `${route.split('?')[0]}|${f.selector}`;
      if (formKeys.has(k)) continue;
      formKeys.add(k);
      forms.push({ route, ...f });
    }
  };

  /** Clicks a few safe buttons; any URL change they cause is recorded, then we return to the page. */
  const clickButtons = async (url: string, p: Page) => {
    const count = Math.min(await p.locator('button:not([type=submit])').count(), MAX_BUTTONS_SCANNED);
    let clicks = 0;
    for (let i = 0; i < count && routes.length < maxPages && clicks < MAX_BUTTON_CLICKS; i++) {
      const probe = (await p.evaluate(buttonProbe(i))) as { clickable: boolean } | null;
      if (!probe?.clickable) continue;
      clicks++;
      const before = p.url();
      try {
        await p.locator('button:not([type=submit])').nth(i).click({ timeout: 2_000 });
        await p.waitForURL((u) => u.href !== before, { timeout: URL_CHANGE_TIMEOUT_MS });
        await p.waitForLoadState('load');
      } catch { /* click failed or the URL did not change */ }
      if (p.url() !== before) {
        record(p.url());
        await p.goto(url, { waitUntil: 'load' });
      }
    }
  };

  const queue: string[] = [ctx.config.baseUrl];
  const queued = new Set<string>([routeKey(base)]);
  while (queue.length && routes.length < maxPages) {
    const url = queue.shift()!;
    try {
      await page.goto(url, { waitUntil: 'load' });
    } catch { continue; }
    const landed = new URL(page.url());
    if (landed.origin !== base.origin || isExcluded(landed.pathname, exclude)) continue;
    const route = landed.pathname + landed.search;
    const isNew = record(page.url());
    if (!isNew) continue; // over the cap, or already visited via a redirect
    try {
    await collectForms(route, page);
    for (const href of (await page.evaluate(LINKS_SCRIPT)) as string[]) {
      let u: URL;
      try { u = new URL(href); } catch { continue; }
      if (!/^https?:$/.test(u.protocol) || u.origin !== base.origin || isExcluded(u.pathname, exclude)) continue;
      const key = routeKey(u);
      if (queued.has(key) || seen.has(key)) continue;
      queued.add(key);
      queue.push(u.origin + u.pathname + u.search);
    }
    await clickButtons(landed.href, page);
    } catch (e) {
      warnings.push(`page failed: ${route}: ${firstLine(e)}`);
    }
  }
  await Promise.all(pending);
  await page.close();
  return { routes, forms, api };
}

/** Crawls the app as each role (`anonymous` = no login) and returns what it found. */
export async function discover(ctx: Ctx, roles: string[], browser?: Browser): Promise<DiscoverData> {
  const own = !browser;
  const b = browser ?? (await launchBrowser());
  const data: DiscoverData = { byRole: {}, warnings: [] };
  try {
    for (const role of roles) {
      let context: BrowserContext;
      try {
        context = role === ANONYMOUS
          ? await b.newContext({ ignoreHTTPSErrors: ctx.env === 'local' })
          : await sessionFor(ctx, b, role);
      } catch (e) {
        if (!(e instanceof SessionError)) throw e;
        data.warnings.push(`session failed for ${role}: ${e.reason}`);
        continue;
      }
      try {
        data.byRole[role] = await crawlRole(ctx, context, data.warnings);
      } catch (e) {
        data.warnings.push(`role failed: ${role}: ${firstLine(e)}`);
      } finally {
        await context.close();
      }
    }
  } finally {
    if (own) await b.close();
  }
  for (const [role, r] of Object.entries(data.byRole)) {
    if (r.routes.length < MIN_ROUTES) data.warnings.push(`few routes found for ${role}`);
  }
  return data;
}

/** Reads the saved DiscoverData, or null when discover has not run (or did not succeed). */
export async function readDiscover(runDir: string): Promise<DiscoverData | null> {
  try {
    const res = JSON.parse(await readFile(join(runDir, 'results', 'discover.json'), 'utf8')) as ScanResult;
    return res.status === 'ok' && res.data ? (res.data as DiscoverData) : null;
  } catch {
    return null;
  }
}

export async function run(args: ParsedArgs): Promise<void> {
  if (!args.run) throw new Error('--run <id> is required');
  const ctx = await openRun(args.project, args.run);
  const flag = args.flags.roles;
  const roles = typeof flag === 'string'
    ? flag.split(',').map((r) => r.trim()).filter(Boolean)
    : [...ctx.config.roles.map((r) => r.name), ANONYMOUS];
  const result = await runScan('discover', ctx, async (c) => ({ findings: [], data: await discover(c, roles) }));
  const d = result.data as DiscoverData | undefined;
  console.log(JSON.stringify({
    status: result.status,
    ...(result.error ? { error: result.error } : {}),
    routes: Object.fromEntries(Object.entries(d?.byRole ?? {}).map(([k, v]) => [k, v.routes.length])),
    warnings: d?.warnings ?? [],
  }));
}
