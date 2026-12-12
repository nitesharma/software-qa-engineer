import type { Browser, Dialog, Page } from 'playwright';
import type { ParsedArgs } from '../cli.js';
import { UsageError } from '../cli.js';
import { can, readApproval, recordCreated, testLabel } from '../lib/approval.js';
import { launchBrowser } from '../lib/browser.js';
import { payloads, XSS_MARKER, type PayloadCategory } from '../lib/payloads.js';
import { openRun, type Ctx } from '../lib/run.js';
import { runScan, type Finding, type ScanOutput } from '../lib/result.js';
import { readDiscover, type FormInfo } from './discover.js';

const ATTEMPT_MS = 15_000;
const PAYMENT = /card|cvc|cvv|iban|account.?number/i;
const VALIDATION = /required|invalid|must|please|can.?t be blank|too (long|short)|not valid/i;

type Field = FormInfo['fields'][number];
type Attempt = { status: number | null; dialog: string | null; pageErrors: string[]; text: string; timedOut: boolean };

/** One value per category, except XSS where every vector is tried. */
const PLAN: [PayloadCategory, string][] = (Object.keys(payloads) as PayloadCategory[])
  .flatMap((c) => (c === 'xss' ? payloads[c] : payloads[c].slice(0, 1)).map((v) => [c, v] as [PayloadCategory, string]));

function validValue(f: Field, runId: string): string {
  switch (f.type) {
    case 'email': return `${testLabel(runId)}@example.test`;
    case 'tel': return '5555550123';
    case 'number': case 'range': return '1';
    case 'date': return '2000-01-01';
    case 'url': return 'https://example.test';
    default: return testLabel(runId);
  }
}

/** Why a form is not fuzzed, or null when it may be. */
function skipReason(ctx: Ctx, form: FormInfo): string | null {
  const authPages = Object.values(ctx.config.auth.pages ?? {}).filter((p): p is string => typeof p === 'string');
  if (authPages.some((p) => new URL(p, ctx.config.baseUrl).pathname === form.route.split('?')[0])) return 'auth page';
  if ((ctx.config.forms?.skip ?? []).some((s) => form.selector.includes(s) || form.route.includes(s))) return 'config forms.skip';
  if (form.fields.some((f) => PAYMENT.test(`${f.name ?? ''} ${f.label ?? ''} ${f.autocomplete ?? ''}`))) return 'payment field';
  if (form.fields.some((f) => f.type === 'password')) return 'password field';
  if (!form.inForm) return 'fields are not inside a <form>';
  return null;
}

async function attempt(page: Page, ctx: Ctx, form: FormInfo, target: Field | null, value: string): Promise<Attempt> {
  const out: Attempt = { status: null, dialog: null, pageErrors: [], text: '', timedOut: false };
  const onDialog = (d: Dialog) => { out.dialog ??= d.message(); d.dismiss().catch(() => undefined); };
  const onError = (e: Error) => out.pageErrors.push(e.message.split('\n')[0]);
  page.on('dialog', onDialog);
  page.on('pageerror', onError);
  try {
    await page.goto(new URL(form.route, ctx.config.baseUrl).href, { waitUntil: 'load', timeout: ATTEMPT_MS });
    const el = page.locator(form.selector).first();
    for (const f of form.fields) {
      if (!f.name) continue;
      const input = el.locator(`[name="${f.name.replace(/"/g, '\\"')}"]`).first();
      if (!(await input.count())) continue;
      const v = f === target ? value : (target === null && f.required ? '' : validValue(f, ctx.runId));
      if (f.type === 'checkbox' || f.type === 'radio') { if (f !== target) await input.check({ timeout: 2000 }).catch(() => undefined); continue; }
      if ((await input.evaluate((n) => n.tagName)) === 'SELECT') {
        await input.selectOption({ index: 1 }, { timeout: 2000 }).catch(() => undefined);
        continue;
      }
      await input.fill(v, { timeout: 2000 });
    }
    const response = page.waitForResponse(
      (r) => r.request().isNavigationRequest() || r.request().method() !== 'GET', { timeout: ATTEMPT_MS },
    );
    // Bypass browser validation: the server's own checks are what is being tested.
    await el.evaluate((f: HTMLFormElement) => { f.noValidate = true; f.requestSubmit ? f.requestSubmit() : f.submit(); });
    const r = await response;
    out.status = r.status();
    await page.waitForLoadState('load', { timeout: ATTEMPT_MS }).catch(() => undefined);
    out.text = await page.locator('body').innerText({ timeout: 2000 }).catch(() => '');
  } catch (e) {
    if (/Timeout/i.test(e instanceof Error ? e.message : String(e))) out.timedOut = true;
    else throw e;
  } finally {
    page.off('dialog', onDialog);
    page.off('pageerror', onError);
  }
  return out;
}

export async function fuzzScan(ctx: Ctx, browser?: Browser): Promise<ScanOutput> {
  const approval = await readApproval(ctx.runDir);
  for (const action of ['fuzz', 'create'] as const) {
    const ok = can(ctx, approval, action);
    if (!ok.ok) return { findings: [], skippedReason: ok.reason };
  }
  const discovered = await readDiscover(ctx.runDir);
  if (!discovered) return { findings: [], skippedReason: 'no discover result: run discover first' };
  const forms = new Map<string, FormInfo>();
  for (const r of Object.values(discovered.byRole)) for (const f of r.forms) forms.set(`${f.route} ${f.selector}`, f);

  const findings: Finding[] = [];
  const seen = new Set<string>();
  const skippedForms: { route: string; selector: string; reason: string }[] = [];
  const blocked: { route: string; selector: string; field: string; category: string }[] = [];
  let attempts = 0;
  const add = (key: string, f: Omit<Finding, 'id'>) => {
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ id: `fuzz-${findings.length + 1}`, ...f });
  };

  const own = !browser;
  const b = browser ?? (await launchBrowser());
  try {
    const context = await b.newContext();
    const page = await context.newPage();
    for (const form of forms.values()) {
      const reason = skipReason(ctx, form);
      if (reason) { skippedForms.push({ route: form.route, selector: form.selector, reason }); continue; }
      const where = `${form.route} ${form.selector}`;
      const record = async (a: Attempt) => {
        if (a.status !== null && a.status < 400) {
          await recordCreated(ctx, { kind: 'form submission', label: testLabel(ctx.runId), locator: `${form.method.toUpperCase()} ${form.action ?? form.route}`, via: 'ui' });
        }
      };
      let formBlocked = false;
      const attemptOrBlock = async (field: Field | null, category: string, value: string) => {
        attempts++;
        const a = await attempt(page, ctx, form, field, value);
        if (a.timedOut) {
          blocked.push({ route: form.route, selector: form.selector, field: field?.name ?? '(all required empty)', category });
          formBlocked = true; // a form that never answers would burn 15s per payload
        }
        await record(a);
        return a;
      };

      for (const field of form.fields) {
        if (!field.name || field.type === 'checkbox' || field.type === 'radio' || field.type === 'hidden' || field.type === 'submit') continue;
        for (const [category, value] of PLAN) {
          if (formBlocked) break;
          const a = await attemptOrBlock(field, category, value);
          const steps = [`Open ${form.route}`, `Fill the other fields with valid values`, `Set ${field.name} to ${JSON.stringify(value.length > 80 ? value.slice(0, 80) + '…' : value)} (${category})`, 'Submit the form'];
          if (a.dialog?.includes(XSS_MARKER)) {
            add(`xss ${where} ${field.name}`, {
              title: `Stored/reflected XSS via field ${field.name}`, severity: 'P0', category: 'security', verified: true,
              route: form.route, steps, expected: 'Submitted text is shown escaped, no script runs',
              actual: `A dialog opened with "${a.dialog}" after submitting the ${category} payload`,
              evidence: { selector: form.selector, computed: { field: field.name, payload: value } },
              suggestedFix: 'Escape user input when rendering it (use the framework\'s default escaping; never insert it as raw HTML).',
              tags: ['fuzz', 'xss', `field:${field.name}`],
            });
          }
          if (a.status !== null && a.status >= 500) {
            add(`5xx ${where} ${field.name}`, {
              title: `Server error (${a.status}) when ${field.name} gets ${category} input`, severity: 'P1', category: 'functional', verified: true,
              route: form.route, steps, expected: 'Invalid input is rejected with a validation message (4xx), not a server error',
              actual: `HTTP ${a.status} on submit`,
              evidence: { selector: form.selector, requests: [{ method: form.method.toUpperCase(), url: new URL(form.action ?? form.route, ctx.config.baseUrl).href, status: a.status }], computed: { field: field.name, category } },
              suggestedFix: `Validate ${field.name} (length, format) before processing and return a 4xx with a message.`,
              tags: ['fuzz', '5xx', `field:${field.name}`],
            });
          }
          if (a.pageErrors.length) {
            add(`pageerror ${where} ${field.name}`, {
              title: `Uncaught page error after submitting ${category} input to ${field.name}`, severity: 'P2', category: 'functional', verified: true,
              route: form.route, steps, expected: 'No uncaught JavaScript errors', actual: a.pageErrors[0],
              evidence: { selector: form.selector, console: a.pageErrors.slice(0, 3) },
              tags: ['fuzz', 'page-error', `field:${field.name}`],
            });
          }
        }
      }

      const required = form.fields.filter((f) => f.required && f.name);
      if (required.length && !formBlocked) {
        const a = await attemptOrBlock(null, 'empty-required', '');
        if (a.status !== null && a.status >= 200 && a.status < 300 && !VALIDATION.test(a.text)) {
          add(`empty-required ${where}`, {
            title: 'Form accepts empty required fields', severity: 'P2', category: 'functional', verified: true,
            route: form.route,
            steps: [`Open ${form.route}`, `Leave ${required.map((f) => f.name).join(', ')} empty (browser validation bypassed)`, 'Submit the form'],
            expected: 'The server rejects the submission with a validation message',
            actual: `HTTP ${a.status} and no validation message`,
            evidence: { selector: form.selector, computed: { fields: required.map((f) => f.name).join(',') } },
            suggestedFix: 'Validate required fields on the server, not only with the HTML required attribute.',
            tags: ['fuzz', 'validation'],
          });
        }
      }
    }
    await context.close();
  } finally {
    if (own) await b.close();
  }
  return { findings, data: { attempts, skippedForms, blocked } };
}

export async function run(args: ParsedArgs): Promise<void> {
  if (!args.run) throw new UsageError('--run <id> is required');
  const ctx = await openRun(args.project, args.run);
  const result = await runScan('fuzz', ctx, (c) => fuzzScan(c));
  const d = result.data as { attempts: number; skippedForms: unknown[]; blocked: unknown[] } | undefined;
  console.log(JSON.stringify({
    status: result.status,
    ...(result.skippedReason ? { skippedReason: result.skippedReason } : {}),
    ...(result.error ? { error: result.error } : {}),
    attempts: d?.attempts ?? 0,
    findings: result.findings.length,
    skippedForms: d?.skippedForms.length ?? 0,
    blocked: d?.blocked.length ?? 0,
  }));
}
