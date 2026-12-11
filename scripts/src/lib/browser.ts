import { access, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext } from 'playwright';
import type { QaConfig } from './config.js';
import type { Ctx } from './run.js';

export class SessionError extends Error {
  constructor(public role: string, public reason: string) {
    super(`Login failed for role "${role}": ${reason}`);
    this.name = 'SessionError';
  }
}

/** Chromium; HTTPS errors are only ignored for local development hosts. */
export async function launchBrowser(): Promise<Browser> {
  return chromium.launch();
}

const LOGIN_TIMEOUT_MS = 10_000;

async function exists(p: string): Promise<boolean> {
  try { await access(p); return true; } catch { return false; }
}

/** Never includes secrets: only the env var NAMES are reported. */
function credentials(ctx: Ctx, role: { name: string; usernameEnv?: string; passwordEnv?: string }): { user: string; pass: string } {
  if (!role.usernameEnv || !role.passwordEnv) throw new SessionError(role.name, 'role needs usernameEnv and passwordEnv');
  const user = ctx.secrets[role.usernameEnv];
  const pass = ctx.secrets[role.passwordEnv];
  if (!user) throw new SessionError(role.name, `${role.usernameEnv} is missing from .qa/.env`);
  if (!pass) throw new SessionError(role.name, `${role.passwordEnv} is missing from .qa/.env`);
  return { user, pass };
}

/** Opens the role's home (or /); a landing on the login page means the cached session is stale. */
async function cacheStillValid(ctx: Ctx, context: BrowserContext, home?: string): Promise<boolean> {
  const page = await context.newPage();
  try {
    await page.goto(new URL(home ?? '/', ctx.config.baseUrl).href);
    const url = new URL(page.url());
    const login = ctx.config.auth.pages.login;
    if (login && url.pathname === new URL(login, ctx.config.baseUrl).pathname) return false;
    return !/login|signin|sign-in/i.test(url.pathname);
  } catch {
    return false;
  } finally {
    await page.close();
  }
}

/**
 * Returns a browser context logged in as `role`. The storage state is cached at runDir/sessions/<role>.json
 * and reused by later calls (the file holds cookies; .qa/runs/ is git-ignored).
 */
export async function sessionFor(
  ctx: Ctx,
  browser: Browser,
  role: string,
  viewport?: { width: number; height: number },
): Promise<BrowserContext> {
  const def = ctx.config.roles.find((r) => r.name === role);
  if (!def) throw new SessionError(role, 'role is not defined in config.roles');
  const local = ctx.env === 'local';
  const base = { ignoreHTTPSErrors: local, viewport: viewport ?? undefined };
  const file = join(ctx.runDir, 'sessions', `${role}.json`);

  if (def.auth === 'none') return browser.newContext(base);
  if (await exists(file)) {
    const cached = await browser.newContext({ ...base, storageState: file });
    if (await cacheStillValid(ctx, cached, def.home)) return cached;
    await cached.close();
    await rm(file, { force: true });
  }

  await mkdir(join(ctx.runDir, 'sessions'), { recursive: true });
  const context = await browser.newContext(base);
  try {
    if (def.auth === 'ui-form') await loginUiForm(ctx, context, def);
    else if (def.auth === 'supabase-password') await loginSupabase(ctx, context, def);
    else await loginClerk(ctx, context, def);
    await context.storageState({ path: file });
    return context;
  } catch (e) {
    await context.close();
    if (e instanceof SessionError) throw e;
    throw new SessionError(role, e instanceof Error ? e.message.split('\n')[0] : 'unexpected error');
  }
}

async function loginUiForm(ctx: Ctx, context: BrowserContext, def: { name: string; usernameEnv?: string; passwordEnv?: string }) {
  const { user, pass } = credentials(ctx, def);
  const loginPath = ctx.config.auth.pages.login;
  if (!loginPath) throw new SessionError(def.name, 'auth.pages.login is not set in config');
  const page = await context.newPage();
  const loginUrl = new URL(loginPath, ctx.config.baseUrl);
  await page.goto(loginUrl.href);
  await page.getByLabel(/email|username/i).first().fill(user);
  const password = page.getByLabel(/password/i).first();
  await password.fill(pass);
  const submit = page.getByRole('button', { name: /log ?in|sign ?in|continue|submit/i });
  if (await submit.count()) await submit.first().click();
  else await password.press('Enter');
  try {
    await page.waitForURL((u) => u.pathname !== loginUrl.pathname, { timeout: LOGIN_TIMEOUT_MS });
  } catch {
    throw new SessionError(def.name, `still on ${loginUrl.pathname} after submitting the login form`);
  }
  await page.close();
}

async function loginSupabase(ctx: Ctx, context: BrowserContext, def: { name: string; usernameEnv?: string; passwordEnv?: string }) {
  const { user, pass } = credentials(ctx, def);
  const sb = ctx.config.supabase;
  if (!sb) throw new SessionError(def.name, 'supabase is not configured');
  const anon = ctx.secrets[sb.anonKeyEnv];
  if (!anon) throw new SessionError(def.name, `${sb.anonKeyEnv} is missing from .qa/.env`);
  const res = await fetch(`${sb.url.replace(/\/$/, '')}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: anon, 'content-type': 'application/json' },
    body: JSON.stringify({ email: user, password: pass }),
    signal: AbortSignal.timeout(LOGIN_TIMEOUT_MS),
  });
  if (!res.ok) throw new SessionError(def.name, `Supabase token endpoint returned HTTP ${res.status}`);
  const session = await res.text();
  const ref = new URL(sb.url).hostname.split('.')[0];
  const page = await context.newPage();
  await page.goto(ctx.config.baseUrl);
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [`sb-${ref}-auth-token`, session] as const);
  await page.close();
}

async function loginClerk(ctx: Ctx, context: BrowserContext, def: { name: string; usernameEnv?: string; passwordEnv?: string }) {
  const { user, pass } = credentials(ctx, def);
  const secret = ctx.secrets.CLERK_SECRET_KEY;
  if (!secret) throw new SessionError(def.name, 'CLERK_SECRET_KEY is missing from .qa/.env');
  process.env.CLERK_SECRET_KEY = secret;
  const { clerkSetup, setupClerkTestingToken, clerk } = await import('@clerk/testing/playwright');
  await clerkSetup();
  const page = await context.newPage();
  await setupClerkTestingToken({ page });
  await page.goto(ctx.config.baseUrl);
  await clerk.signIn({ page, signInParams: { strategy: 'password', identifier: user, password: pass } });
  await page.close();
}

/** True when `pathname` is one of the `crawl.exclude` paths (or below one). */
export function isExcluded(pathname: string, exclude: string[]): boolean {
  return exclude.some((p) => pathname === p || pathname.startsWith(p));
}

/**
 * Read-only guard for crawling/inspection contexts: aborts every non-GET/HEAD request (reporting same-origin
 * ones to `onBlocked`) and every navigation to another origin or to a `crawl.exclude` path (e.g. logout).
 */
export async function installReadOnlyGuard(
  context: BrowserContext,
  cfg: QaConfig,
  onBlocked?: (call: { method: string; url: string }) => void,
): Promise<void> {
  const base = new URL(cfg.baseUrl);
  await context.route('**/*', async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    const method = req.method();
    if (method !== 'GET' && method !== 'HEAD') {
      if (u.origin === base.origin) onBlocked?.({ method, url: u.pathname + u.search });
      await route.abort('blockedbyclient');
      return;
    }
    if (req.isNavigationRequest() && (u.origin !== base.origin || isExcluded(u.pathname, cfg.crawl.exclude))) {
      await route.abort('blockedbyclient');
      return;
    }
    await route.continue();
  });
}
