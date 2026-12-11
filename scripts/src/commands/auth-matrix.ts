import { UsageError, type ParsedArgs } from '../cli.js';
import { installReadOnlyGuard, launchBrowser, sessionFor, SessionError } from '../lib/browser.js';
import { Findings, loginLike, screenshot } from '../lib/auth-checks.js';
import { openRun, type Ctx } from '../lib/run.js';
import { runScan } from '../lib/result.js';
import { readDiscover } from './discover.js';
import type { Browser, BrowserContext } from 'playwright';

export type MatrixRow = { role: string; route: string; expected: 'allow' | 'deny' | 'unspecified'; actual: 'allow' | 'deny' };
export type AuthMatrixData = { matrix: MatrixRow[]; warnings: string[] };

const ANONYMOUS = 'anonymous';
const NAV_TIMEOUT_MS = 15_000;
const FORBIDDEN = /403|forbidden|unauthori[sz]ed|access denied|not allowed/i;

const escapeRe = (c: string) => c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

function globRe(pattern: string): RegExp {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === '*') {
      if (pattern[i + 1] === '*') { re += '.*'; i++; } else re += '[^/]*';
    } else re += escapeRe(pattern[i]);
  }
  return new RegExp(`^${re}$`);
}

/** Simple glob on a URL path: `*` matches one segment, `**` matches anything; `/x/**` also matches `/x`. */
export function matchGlob(pattern: string, path: string): boolean {
  const clean = path.split(/[?#]/)[0].replace(/(.)\/+$/, '$1');
  if (globRe(pattern).test(clean)) return true;
  return pattern.endsWith('/**') && globRe(pattern.slice(0, -3) || '/').test(clean);
}

/** `deny` wins over `allow`; `unspecified` when no rule for the role matches. */
export function expectedFor(ctx: Ctx, role: string, route: string): MatrixRow['expected'] {
  const rules = ctx.config.access.filter((r) => r.role === role);
  if (rules.some((r) => r.deny.some((p) => matchGlob(p, route)))) return 'deny';
  if (rules.some((r) => r.allow.some((p) => matchGlob(p, route)))) return 'allow';
  return 'unspecified';
}

export async function authMatrix(ctx: Ctx, roles: string[], routes: string[], browser?: Browser) {
  const own = !browser;
  const b = browser ?? (await launchBrowser());
  const out = new Findings('AM', 'security');
  const data: AuthMatrixData = { matrix: [], warnings: [] };
  const loginPath = ctx.config.auth.pages.login;
  try {
    for (const role of roles) {
      let context: BrowserContext;
      try {
        context = role === ANONYMOUS ? await b.newContext({ ignoreHTTPSErrors: ctx.env === 'local' }) : await sessionFor(ctx, b, role);
      } catch (e) {
        if (!(e instanceof SessionError)) throw e;
        data.warnings.push(`session failed for ${role}: ${e.reason}`);
        continue;
      }
      try {
        await installReadOnlyGuard(context, ctx.config); // visiting must never change data
        const page = await context.newPage();
        page.setDefaultNavigationTimeout(NAV_TIMEOUT_MS);
        for (const route of routes) {
          const want = new URL(route, ctx.config.baseUrl);
          let status = 0;
          try {
            status = (await page.goto(want.href, { waitUntil: 'load' }))?.status() ?? 0;
          } catch (e) {
            data.warnings.push(`could not visit ${route} as ${role}: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}`);
            continue;
          }
          const final = new URL(page.url());
          // R11: a redirect to a login page is a denial even with HTTP 200 (a route that is itself a login page is not).
          // A redirect to a 403-style page is a denial. Any other redirect is only assumed to be access, so a P0 from it is unverified.
          const moved = final.pathname.replace(/(.)\/+$/, '$1') !== want.pathname.replace(/(.)\/+$/, '$1');
          const bounced = moved && loginLike(final.pathname, loginPath);
          const forbidden = moved && !bounced && FORBIDDEN.test(`${final.pathname} ${await page.title()}`);
          const actual: MatrixRow['actual'] = status >= 400 || bounced || forbidden ? 'deny' : 'allow';
          const redirectedOnly = actual === 'allow' && moved;
          const expected = expectedFor(ctx, role, route);
          data.matrix.push({ role, route, expected, actual });
          const steps = [`Log in as ${role}`, `Open ${route}`];
          if (expected === 'deny' && actual === 'allow') {
            const shot = await screenshot(ctx, page, `matrix-${role}-${route}`);
            out.add({
              title: `${role} can open ${route} but should be denied`, severity: 'P0', category: 'security', route, steps, verified: !redirectedOnly,
              expected: 'HTTP 4xx or a redirect to the login page', actual: redirectedOnly ? `HTTP ${status}, redirected to ${final.pathname} (not a login or 403 page, so access is assumed)` : `HTTP ${status}, landed on ${final.pathname}`,
              suggestedFix: 'Enforce the role check on the server for this route and its data.', screenshots: [shot], tags: ['access-control'],
            });
          } else if (expected === 'allow' && actual === 'deny') {
            out.add({
              title: `${role} cannot open ${route} but should be allowed`, severity: 'P1', category: 'functional', route, steps,
              expected: 'The page opens', actual: `HTTP ${status}, landed on ${final.pathname}`, tags: ['access-control'],
            });
          }
        }
      } finally {
        await context.close();
      }
    }
  } finally {
    if (own) await b.close();
  }
  return { findings: out.list, data };
}

export async function run(args: ParsedArgs): Promise<void> {
  if (!args.run) throw new UsageError('--run <id> is required');
  const ctx = await openRun(args.project, args.run);
  const found = await readDiscover(ctx.runDir);
  if (!found) throw new UsageError('No discover results for this run; run `discover` first');
  const routes = [...new Set(Object.values(found.byRole).flatMap((r) => r.routes))];
  const roles = [...ctx.config.roles.map((r) => r.name), ANONYMOUS];
  const result = await runScan('auth-matrix', ctx, (c) => authMatrix(c, roles, routes));
  const d = result.data as AuthMatrixData | undefined;
  console.log(JSON.stringify({
    status: result.status,
    ...(result.error ? { error: result.error } : {}),
    rows: d?.matrix.length ?? 0,
    findings: result.findings.length,
    warnings: d?.warnings ?? [],
  }));
}
