import type { Browser } from 'playwright';
import { chromium } from 'playwright';
import type { ParsedArgs } from '../cli.js';
import { UsageError } from '../cli.js';
import { installReadOnlyGuard, launchBrowser } from '../lib/browser.js';
import { openRun, type Ctx } from '../lib/run.js';
import { runScan, type Finding, type ScanOutput, type Severity } from '../lib/result.js';
import { readDiscover } from './discover.js';

const SLOW_MS = 1000;
const LARGE_BYTES = 1_000_000;
const LIGHTHOUSE_ROUTES = 5;
const MAX_ROUTES = 20;
const NAV_TIMEOUT_MS = 30_000;
const CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo'] as const;

type Scores = Record<(typeof CATEGORIES)[number], number | null>;

async function pickRoutes(ctx: Ctx, flag: string | undefined, warnings: string[]): Promise<string[]> {
  if (flag) return flag.split(',').map((r) => r.trim()).filter(Boolean);
  const d = await readDiscover(ctx.runDir);
  if (!d) {
    warnings.push('no discover result and no --routes: checking / only');
    return ['/'];
  }
  const all = new Set<string>(['/']);
  for (const r of Object.values(d.byRole)) for (const route of r.routes) all.add(route);
  return [...all].slice(0, MAX_ROUTES);
}

/** Lighthouse (mobile preset) on one URL, using Playwright's Chromium unless CHROME_PATH is set (ruling R2). */
async function lighthouseScores(url: string): Promise<Scores> {
  const { default: lighthouse } = await import('lighthouse');
  const chromeLauncher = await import('chrome-launcher');
  const chrome = await chromeLauncher.launch({
    chromePath: process.env.CHROME_PATH || chromium.executablePath(),
    chromeFlags: ['--headless=new', '--no-sandbox', '--disable-gpu'],
  });
  try {
    const result = await lighthouse(url, { port: chrome.port, output: 'json', logLevel: 'error', onlyCategories: [...CATEGORIES] });
    const cats = result?.lhr.categories ?? {};
    return Object.fromEntries(CATEGORIES.map((c) => {
      const s = cats[c]?.score;
      return [c, typeof s === 'number' ? Math.round(s * 100) : null];
    })) as Scores;
  } finally {
    await chrome.kill();
  }
}

export async function perfScan(ctx: Ctx, routesFlag?: string, browser?: Browser): Promise<ScanOutput> {
  const warnings: string[] = [];
  const routes = await pickRoutes(ctx, routesFlag, warnings);
  const findings: Finding[] = [];
  const seen = new Set<string>();
  const add = (key: string, f: Omit<Finding, 'id' | 'category' | 'verified'>) => {
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ id: `perf-${findings.length + 1}`, category: 'performance', verified: true, ...f });
  };

  // Request timing and size, read-only.
  const own = !browser;
  const b = browser ?? (await launchBrowser());
  try {
    const context = await b.newContext();
    await installReadOnlyGuard(context, ctx.config);
    for (const route of routes) {
      const page = await context.newPage();
      const pending: Promise<void>[] = [];
      page.on('requestfinished', (req) => {
        pending.push((async () => {
          const t = req.timing();
          const ms = Math.round(t.responseEnd);
          const sizes = await req.sizes().catch(() => null);
          const bytes = sizes?.responseBodySize ?? 0;
          const resp = await req.response();
          const url = req.url().split('?')[0];
          const path = new URL(url).pathname;
          if ((req.resourceType() === 'fetch' || req.resourceType() === 'xhr') && ms > SLOW_MS) {
            add(`slow ${url}`, {
              title: `Slow API request: ${path} took ${ms} ms`, severity: 'P2', route,
              steps: [`Open ${route}`, `Watch the ${req.method()} ${path} request`],
              expected: `API requests finish within ${SLOW_MS} ms`, actual: `${ms} ms`,
              evidence: { requests: [{ method: req.method(), url, status: resp?.status() }], computed: { ms: String(ms) } },
              suggestedFix: 'Profile the endpoint (slow query, missing index, N+1, cold start); cache or paginate.',
              tags: ['performance', 'slow-request'],
            });
          }
          if (bytes > LARGE_BYTES) {
            add(`large ${url}`, {
              title: `Large response: ${path} is ${(bytes / 1_000_000).toFixed(1)} MB`, severity: 'P3', route,
              steps: [`Open ${route}`, `Watch the ${path} response`],
              expected: `Responses stay under ${(LARGE_BYTES / 1_000_000).toFixed(0)} MB`, actual: `${bytes} bytes`,
              evidence: { requests: [{ method: req.method(), url, status: resp?.status() }], computed: { bytes: String(bytes) } },
              suggestedFix: 'Compress, code-split or lazy-load it; serve images in modern formats at the displayed size.',
              tags: ['performance', 'large-response'],
            });
          }
        })().catch(() => undefined));
      });
      try {
        await page.goto(new URL(route, ctx.config.baseUrl).href, { waitUntil: 'networkidle', timeout: NAV_TIMEOUT_MS });
      } catch (e) {
        warnings.push(`could not load ${route}: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}`);
      }
      await Promise.all(pending);
      await page.close();
    }
    await context.close();
  } finally {
    if (own) await b.close();
  }

  // Lighthouse scores, best effort.
  let lighthouse: Record<string, Scores> | null = {};
  for (const route of routes.slice(0, LIGHTHOUSE_ROUTES)) {
    try {
      const scores = await lighthouseScores(new URL(route, ctx.config.baseUrl).href);
      lighthouse[route] = scores;
      for (const c of CATEGORIES) {
        const s = scores[c];
        if (s === null || s >= 80) continue;
        const severity: Severity = s < 50 ? 'P2' : 'P3';
        add(`lh ${route} ${c}`, {
          title: `Lighthouse ${c} score ${s} on ${route}`, severity, route,
          steps: [`Run Lighthouse (mobile) on ${route}`],
          expected: `${c} score of at least 80`, actual: `${s}`,
          evidence: { computed: { category: c, score: String(s) } },
          suggestedFix: 'Open the Lighthouse report for this route and fix the top opportunities.',
          tags: ['performance', 'lighthouse', `lighthouse:${c}`],
        });
      }
    } catch (e) {
      warnings.push(`Lighthouse could not run: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}`);
      lighthouse = null;
      break;
    }
  }
  return { findings, data: { lighthouse, routes, warnings } };
}

export async function run(args: ParsedArgs): Promise<void> {
  if (!args.run) throw new UsageError('--run <id> is required');
  const ctx = await openRun(args.project, args.run);
  const routes = typeof args.flags.routes === 'string' ? args.flags.routes : undefined;
  const result = await runScan('perf', ctx, (c) => perfScan(c, routes));
  const d = result.data as { warnings: string[] } | undefined;
  console.log(JSON.stringify({
    status: result.status,
    ...(result.error ? { error: result.error } : {}),
    findings: result.findings.length,
    warnings: d?.warnings ?? [],
  }));
}
