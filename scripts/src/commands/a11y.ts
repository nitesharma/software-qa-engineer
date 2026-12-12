import { mkdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import type { Browser, BrowserContext, Page } from 'playwright';
import type { ParsedArgs } from '../cli.js';
import { UsageError } from '../cli.js';
import { installReadOnlyGuard, launchBrowser, sessionFor, SessionError } from '../lib/browser.js';
import { openRun, type Ctx } from '../lib/run.js';
import { runScan, type Finding, type Severity } from '../lib/result.js';
import { readDiscover } from './discover.js';

const ANONYMOUS = 'anonymous';
const MOBILE_MAX_WIDTH = 768;
const MIN_TARGET = 24;
const MAX_LISTED = 5;
const NAV_TIMEOUT_MS = 15_000;
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'];

type ContrastEntry = { tag: string; text: string; ratio: number; required: number; selector: string };
type ContrastResult = { failures: ContrastEntry[]; totalFailures: number; needsManualCheck: ContrastEntry[] };
type SmallTarget = { selector: string; width: number; height: number };

const AXE_SEVERITY: Record<string, Severity> = { critical: 'P1', serious: 'P2', moderate: 'P3', minor: 'P3' };

// Evaluated as a string so no bundler helper leaks into the page.
const OVERFLOW_SCRIPT = `(() => {
  const scrollWidth = document.documentElement.scrollWidth, innerWidth = window.innerWidth;
  window.scrollTo(1, 0);
  // overflow:hidden still allows programmatic scrolling, so also require the viewport to be user-scrollable.
  const h = getComputedStyle(document.documentElement).overflowX;
  const viewportX = h === 'visible' ? getComputedStyle(document.body).overflowX : h;
  const scrollable = window.scrollX > 0 && viewportX !== 'hidden' && viewportX !== 'clip';
  window.scrollTo(0, 0);
  return { scrollWidth, innerWidth, scrollable };
})()`;

const TARGET_SCRIPT = `(() => {
  const MIN = ${MIN_TARGET};
  const sel = (el) => el.id ? '#' + el.id : el.tagName.toLowerCase() + (el.getAttribute('class') ? '.' + el.getAttribute('class').trim().split(/\\s+/).join('.') : '');
  const visible = (el) => {
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && el.getClientRects().length > 0;
  };
  // WCAG 2.5.8 inline exception: a link that sits inside a run of text.
  const inline = (el) => el.tagName === 'A' && el.parentElement && Array.from(el.parentElement.childNodes)
    .some((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
  const clipped = (el) => {
    const cs = getComputedStyle(el);
    return (cs.clip && /rect\\(\\s*0(px)?[ ,]+0(px)?[ ,]+0(px)?[ ,]+0(px)?\\s*\\)/.test(cs.clip))
      || /inset\\(\\s*(50|100)%/.test(cs.clipPath || '');
  };
  // WCAG equivalent-target exception: a control whose label is itself large enough.
  const bigLabel = (el) => Array.from(el.labels || []).some((l) => {
    const lr = l.getBoundingClientRect();
    return lr.width >= MIN && lr.height >= MIN;
  });
  const out = [];
  for (const el of document.querySelectorAll('a, button, input, select, textarea, [role=button], [onclick]')) {
    if (el.matches('input[type=hidden]') || !visible(el) || inline(el)) continue;
    if (parseFloat(getComputedStyle(el).opacity) === 0 || clipped(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 1 && r.height <= 1) continue;
    if (bigLabel(el)) continue;
    if (r.width < MIN || r.height < MIN) out.push({ selector: sel(el), width: Math.round(r.width), height: Math.round(r.height) });
  }
  return out;
})()`;

export const slugOf = (route: string) =>
  `${route.replace(/^\/+/, '').replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '') || 'home'}-${createHash('sha1').update(route).digest('hex').slice(0, 6)}`;

const FIELD_TAGS = new Set(['input', 'textarea', 'select']);
/** Field values can hold secrets or PII: never echo them. Other text is truncated. */
export function safeText(c: { tag: string; text: string }): string {
  return FIELD_TAGS.has(c.tag.toLowerCase()) ? '<form field>' : c.text.slice(0, 40);
}

const contrastScript = readFile(join(dirname(fileURLToPath(import.meta.url)), '..', 'browser', 'contrast-scan.js'), 'utf8');

type Target = { route: string; role: string };

/** Routes to scan: explicit ones as anonymous, else discover's per role (first role wins), else `/`. */
export async function pickTargets(ctx: Ctx, routesFlag: string | undefined, warnings: string[]): Promise<Target[]> {
  if (routesFlag) return routesFlag.split(',').map((r) => r.trim()).filter(Boolean).map((route) => ({ route, role: ANONYMOUS }));
  const found = await readDiscover(ctx.runDir);
  if (!found) {
    warnings.push('no discover result and no --routes: scanning / only (run `discover` first for full coverage)');
    return [{ route: '/', role: ANONYMOUS }];
  }
  const seen = new Set<string>();
  const out: Target[] = [];
  const roles = [ANONYMOUS, ...Object.keys(found.byRole).filter((r) => r !== ANONYMOUS)];
  for (const role of roles) {
    for (const route of found.byRole[role]?.routes ?? []) {
      if (seen.has(route)) continue;
      seen.add(route);
      out.push({ route, role });
    }
  }
  return out;
}

async function scanPage(
  ctx: Ctx, page: Page, t: Target, vp: { name: string; width: number }, isMobile: boolean, out: Finding[],
): Promise<void> {
  const base = { category: 'a11y' as const, route: t.route, viewport: vp.name, verified: true };
  const roleTag = `role:${t.role}`;
  type Draft = Omit<Finding, 'id'>;
  const drafts: Draft[] = [];
  const steps = [`Open ${t.route} at ${vp.width}px wide (${vp.name})${t.role === ANONYMOUS ? '' : ` as ${t.role}`}`];
  const add = (d: Omit<Draft, 'category' | 'route' | 'viewport' | 'steps' | 'verified'> & { verified?: boolean }) =>
    drafts.push({ ...base, steps, ...d });

  // contrast and target size have their own checks below; axe's versions would duplicate them.
  const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).disableRules(['color-contrast', 'target-size']).analyze();
  for (const v of axe.violations) {
    const selectors = v.nodes.map((n) => n.target.map(String).join(' ')).filter(Boolean);
    add({
      title: `${v.help} (${v.id})`,
      severity: AXE_SEVERITY[v.impact ?? 'minor'] ?? 'P3',
      expected: 'Page passes the axe-core rule with no violations',
      actual: `${v.nodes.length} element(s) fail "${v.id}": ${selectors.slice(0, MAX_LISTED).join(', ')}`,
      evidence: { selector: selectors[0], computed: { rule: v.id, impact: v.impact ?? 'unknown', nodes: String(v.nodes.length) } },
      suggestedFix: v.helpUrl,
      tags: ['a11y', `axe:${v.id}`, roleTag],
    });
  }

  const contrast = (await page.evaluate(await contrastScript)) as ContrastResult;
  if (contrast.failures.length) {
    const worst = contrast.failures[0];
    const list = contrast.failures.slice(0, MAX_LISTED)
      .map((c) => `${c.selector} "${safeText(c)}" ${c.ratio.toFixed(2)}:1 (needs ${c.required}:1)`).join('; ');
    add({
      title: 'Text contrast below WCAG AA',
      severity: 'P2',
      expected: 'Text contrast of at least 4.5:1 (3:1 for large text)',
      actual: `${contrast.totalFailures} element(s) fail, worst first: ${list}`,
      evidence: { selector: worst.selector, computed: { ratio: worst.ratio.toFixed(2), required: String(worst.required) } },
      suggestedFix: 'Darken the text or lighten the background until the ratio meets the required minimum.',
      tags: ['a11y', 'contrast', roleTag],
    });
  }
  if (contrast.needsManualCheck.length) {
    add({
      title: 'Contrast needs a manual check (text over image or gradient)',
      severity: 'P3',
      verified: false,
      expected: 'Text stays readable over its background',
      actual: `${contrast.needsManualCheck.length} element(s) sit on an image or gradient: ${contrast.needsManualCheck.slice(0, MAX_LISTED).map((c) => c.selector).join(', ')}`,
      evidence: { selector: contrast.needsManualCheck[0].selector },
      tags: ['a11y', 'contrast', 'manual-check', roleTag],
    });
  }

  if (vp.width <= MOBILE_MAX_WIDTH) {
    const o = (await page.evaluate(OVERFLOW_SCRIPT)) as { scrollWidth: number; innerWidth: number; scrollable: boolean };
    if (o.scrollWidth > o.innerWidth + 1 && o.scrollable) {
      add({
        title: 'Page scrolls horizontally on a narrow viewport',
        severity: 'P2',
        expected: `Content fits within ${o.innerWidth}px`,
        actual: `Document is ${o.scrollWidth}px wide in a ${o.innerWidth}px viewport`,
        evidence: { computed: { scrollWidth: String(o.scrollWidth), innerWidth: String(o.innerWidth) } },
        suggestedFix: 'Use fluid widths (max-width: 100%) and let wide content wrap or scroll inside its own container.',
        tags: ['a11y', 'overflow', roleTag],
      });
    }
  }

  if (isMobile) {
    const small = (await page.evaluate(TARGET_SCRIPT)) as SmallTarget[];
    if (small.length) {
      add({
        title: `Touch targets smaller than ${MIN_TARGET}x${MIN_TARGET}px`,
        severity: 'P3',
        expected: `Interactive elements are at least ${MIN_TARGET}x${MIN_TARGET} CSS px (WCAG 2.5.8)`,
        actual: `${small.length} target(s) too small: ${small.slice(0, MAX_LISTED).map((s) => `${s.selector} ${s.width}x${s.height}`).join(', ')}`,
        evidence: { selector: small[0].selector, computed: { count: String(small.length), smallest: `${small[0].width}x${small[0].height}` } },
        suggestedFix: 'Increase width/height or padding so the clickable area is at least 24x24 CSS px.',
        tags: ['a11y', 'target-size', roleTag],
      });
    }
  }

  if (!drafts.length) return;
  const rel = join('evidence', `a11y-${slugOf(t.route)}-${vp.name}.png`);
  await mkdir(join(ctx.runDir, 'evidence'), { recursive: true });
  await page.screenshot({ path: join(ctx.runDir, rel) });
  for (const d of drafts) {
    out.push({ ...d, id: `A11Y-${String(out.length + 1).padStart(3, '0')}`, evidence: { ...d.evidence, screenshots: [rel] } });
  }
}

export async function a11yScan(ctx: Ctx, routesFlag?: string, browser?: Browser) {
  const warnings: string[] = [];
  const targets = await pickTargets(ctx, routesFlag, warnings);
  const findings: Finding[] = [];
  const own = !browser;
  const b = browser ?? (await launchBrowser());
  const viewports = ctx.config.viewports;
  const mobile = viewports.find((v) => v.width <= MOBILE_MAX_WIDTH);
  const roles = [...new Set(targets.map((t) => t.role))];
  const used = new Set<string>();
  try {
    for (const role of roles) {
      for (const vp of viewports) {
        let context: BrowserContext;
        try {
          context = role === ANONYMOUS
            ? await b.newContext({ ignoreHTTPSErrors: ctx.env === 'local', viewport: { width: vp.width, height: vp.height } })
            : await sessionFor(ctx, b, role, { width: vp.width, height: vp.height });
        } catch (e) {
          if (!(e instanceof SessionError)) throw e;
          warnings.push(`session failed for ${role}: ${e.reason}`);
          break;
        }
        try {
          await installReadOnlyGuard(context, ctx.config); // scanning must never change data
          for (const t of targets.filter((x) => x.role === role)) {
            const page = await context.newPage();
            page.setDefaultNavigationTimeout(NAV_TIMEOUT_MS);
            try {
              const resp = await page.goto(new URL(t.route, ctx.config.baseUrl).href, { waitUntil: 'load' });
              const status = resp?.status() ?? 0;
              if (status >= 400) { warnings.push(`skipped ${t.route} at ${vp.name}: HTTP ${status}`); continue; }
              const land = new URL(page.url()).pathname;
              const loginLike = (p: string) => /login|signin|sign-in/i.test(p);
              if (role !== ANONYMOUS && loginLike(land) && !loginLike(t.route)) {
                warnings.push(`skipped ${t.route} at ${vp.name}: redirected to ${land} (session not accepted)`);
                continue;
              }
              await scanPage(ctx, page, t, vp, vp === mobile, findings);
              used.add(`${t.route}@${vp.name}`);
            } catch (e) {
              warnings.push(`could not scan ${t.route} at ${vp.name}: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}`);
            } finally {
              await page.close();
            }
          }
        } finally {
          await context.close();
        }
      }
    }
  } finally {
    if (own) await b.close();
  }
  return { findings, data: { routes: targets, pagesScanned: used.size, warnings } };
}

export async function run(args: ParsedArgs): Promise<void> {
  if (!args.run) throw new UsageError('--run <id> is required');
  const ctx = await openRun(args.project, args.run);
  const routes = typeof args.flags.routes === 'string' ? args.flags.routes : undefined;
  const result = await runScan('a11y', ctx, (c) => a11yScan(c, routes));
  const d = result.data as { pagesScanned: number; warnings: string[] } | undefined;
  console.log(JSON.stringify({
    status: result.status,
    ...(result.error ? { error: result.error } : {}),
    pagesScanned: d?.pagesScanned ?? 0,
    findings: result.findings.length,
    warnings: d?.warnings ?? [],
  }));
}
