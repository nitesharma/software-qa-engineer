import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { UsageError, type ParsedArgs } from '../cli.js';
import { launchBrowser } from '../lib/browser.js';
import { QaConfigSchema, type AuthModule, type AuthModuleName } from '../lib/config.js';
import { openRun, type Ctx } from '../lib/run.js';
import { runScan, type ScanResult } from '../lib/result.js';

export type AuthDetectData = { modules: AuthModule[]; warnings: string[] };

const NAV_TIMEOUT_MS = 15_000;
const MAX_EVIDENCE_PER_SIGNAL = 3;
const HYDRATE_TIMEOUT_MS = 5_000;
const MODULE_NAMES = QaConfigSchema.shape.auth.shape.modules.element.shape.name.options as readonly AuthModuleName[];

const AUTH_DEPS = [/^@clerk\//, /^@supabase\//, /^next-auth$/, /^firebase$/, /^@auth0\//];

/** Text signals matched against links, buttons, labels and headings. */
const TEXT_SIGNALS: { module: AuthModuleName; re: RegExp }[] = [
  { module: 'reset-password', re: /\b(forgot|reset)\b.{0,20}\b(password|passcode|pin)\b/i },
  { module: 'signup', re: /\b(sign ?up|register|create (an )?account)\b/i },
  { module: 'social', re: /(continue|sign in) with (google|github|apple|facebook|microsoft)/i },
  { module: 'remember-me', re: /remember me|keep me signed in/i },
  { module: 'magic-link', re: /magic link|email me a link/i },
  { module: 'sso', re: /\bsso\b|single sign-on/i },
];

// Evaluated as a string so no bundler helper leaks into the page.
const PAGE_SCRIPT = `(() => {
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const clean = (t) => (t || '').replace(/\\s+/g, ' ').trim();
  const texts = [];
  // Skip the site's own header/footer/nav (newsletter "Sign up" etc.), but not a card or form footer
  // inside the content, where "Don't have an account? Sign up" usually lives.
  const siteChrome = (el) => {
    const c = el.closest('footer, nav, header');
    return !!c && !c.closest('main, form, article, section, dialog, [role=dialog], [role=main]');
  };
  const add = (kind, sel) => document.querySelectorAll(sel).forEach((el) => {
    if (!visible(el) || siteChrome(el)) return;
    const t = clean(el.tagName === 'INPUT' ? el.value : el.textContent);
    if (t && t.length <= 120) texts.push({ kind, text: t });
  });
  add('link', 'a');
  add('button', 'button, input[type=submit], input[type=button], [role=button]');
  add('label', 'label');
  add('heading', 'h1, h2, h3');
  const inputs = Array.from(document.querySelectorAll('input')).filter(visible);
  const hasPassword = inputs.some((i) => i.type === 'password');
  const labelOf = (i) => (i.labels && i.labels[0] ? i.labels[0].textContent : '') + ' ' + (i.getAttribute('aria-label') || '') + ' ' + (i.placeholder || '') + ' ' + (i.name || '');
  const codeInput = inputs.some((i) => {
    if (i.type === 'password') return false;
    if ((i.getAttribute('autocomplete') || '').toLowerCase() === 'one-time-code') return true;
    const max = parseInt(i.getAttribute('maxlength') || '0', 10);
    const numeric = i.getAttribute('inputmode') === 'numeric' || /^(\\[0-9\\]|\\\\d)/.test(i.getAttribute('pattern') || '');
    return max >= 4 && max <= 8 && numeric && /\\b(otp|one[- ]time|verification|security|sms) ?code\\b/i.test(labelOf(i));
  });
  const oneTimeAttr = inputs.some((i) => i.type !== 'password' && (i.getAttribute('autocomplete') || '').toLowerCase() === 'one-time-code');
  return { hasPassword, codeInput, oneTimeAttr, hasEmailOrPassword: inputs.some((i) => i.type === 'password' || i.type === 'email' || /email/i.test(labelOf(i))), texts };
})()`;

type PageSignals = {
  hasPassword: boolean;
  codeInput: boolean;
  oneTimeAttr: boolean;
  hasEmailOrPassword: boolean;
  texts: { kind: string; text: string }[];
};

type Evidence = Map<AuthModuleName, string[]>;

function addEvidence(ev: Evidence, name: AuthModuleName, line: string): void {
  const list = ev.get(name) ?? [];
  if (!list.includes(line)) list.push(line);
  ev.set(name, list);
}

async function readText(path: string): Promise<string | null> {
  try { return await readFile(path, 'utf8'); } catch { return null; }
}

/** Provider dependencies from package.json. A dependency alone proves no module, so these only support detected ones. */
async function packageEvidence(projectDir: string): Promise<string[]> {
  const text = await readText(join(projectDir, 'package.json'));
  if (!text) return [];
  try {
    const pkg = JSON.parse(text) as Record<string, Record<string, string> | undefined>;
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    return Object.keys(deps).filter((d) => AUTH_DEPS.some((re) => re.test(d))).map((d) => `package.json: ${d}`);
  } catch {
    return [];
  }
}

/** Only explicit `key = true` lines inside the named section count. */
function tomlSections(text: string): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  let cur: Map<string, string> | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (/^\[\[.*\]\]$/.test(line)) { cur = undefined; continue; }
    const sec = /^\[([^\[\]]+)\]$/.exec(line);
    if (sec) { cur = out.get(sec[1].trim()) ?? new Map(); out.set(sec[1].trim(), cur); continue; }
    const kv = /^([A-Za-z0-9_]+)\s*=\s*(.+)$/.exec(line);
    if (kv && cur) cur.set(kv[1], kv[2].trim());
  }
  return out;
}

async function supabaseEvidence(projectDir: string, ev: Evidence): Promise<void> {
  const text = await readText(join(projectDir, 'supabase', 'config.toml'));
  if (!text) return;
  const sections = tomlSections(text);
  const globalSignupOff = sections.get('auth')?.get('enable_signup') === 'false';
  for (const [section, kv] of sections) {
    if (section === 'auth.email' && kv.get('enable_signup') === 'true') {
      if (globalSignupOff) continue;
      addEvidence(ev, 'signup', 'supabase/config.toml: [auth.email] enable_signup = true');
    } else if (section === 'auth.sms' && kv.get('enable_signup') === 'true') {
      if (globalSignupOff) continue;
      addEvidence(ev, 'otp', 'supabase/config.toml: [auth.sms] enable_signup = true');
    } else if (/^auth\.external\.[A-Za-z0-9_-]+$/.test(section) && kv.get('enabled') === 'true') {
      addEvidence(ev, 'social', `supabase/config.toml: [${section}] enabled = true`);
    }
  }
}

async function uiEvidence(ctx: Ctx, ev: Evidence, warnings: string[]): Promise<void> {
  const pages = Object.entries(ctx.config.auth.pages).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1] !== '');
  if (!pages.length) return;
  const browser = await launchBrowser();
  try {
    const context = await browser.newContext();
    try {
      for (const [kind, path] of pages) {
        const page = await context.newPage();
        try {
          let status = 0;
          try {
            const res = await page.goto(new URL(path, ctx.config.baseUrl).href, { timeout: NAV_TIMEOUT_MS });
            status = res?.status() ?? 0;
          } catch (e) {
            warnings.push(`${path}: unreachable (${(e as Error).message.split('\n')[0]})`);
            continue;
          }
          if (status === 0 || status >= 400) {
            warnings.push(`${path}: unreachable (HTTP ${status})`);
            continue;
          }
          const wanted = new URL(path, ctx.config.baseUrl).pathname.replace(/\/+$/, '') || '/';
          const landed = new URL(page.url()).pathname.replace(/\/+$/, '') || '/';
          if (landed !== wanted) {
            warnings.push(`${kind} page redirected to ${landed}`);
            continue;
          }
          // Hydrating SPAs render their forms late; wait on a selector, never a fixed sleep.
          await page.waitForSelector('input, form, button', { timeout: HYDRATE_TIMEOUT_MS }).catch(() => undefined);
          const s = (await page.evaluate(PAGE_SCRIPT)) as PageSignals;
          const before = [...ev.values()].reduce((n, l) => n + l.length, 0);
          // A password field only proves password login on the login page (signup/reset forms have one too).
          if (kind === 'login' && s.hasPassword) addEvidence(ev, 'email-password', `${path}: input[type=password]`);
          if (s.oneTimeAttr) addEvidence(ev, 'otp', `${path}: input[autocomplete=one-time-code]`);
          else if (s.codeInput) addEvidence(ev, 'otp', `${path}: input for a 4-8 digit code`);
          if (kind === 'signup' && s.hasEmailOrPassword) addEvidence(ev, 'signup', `${path}: sign-up form`);
          if (kind === 'reset' && s.hasEmailOrPassword) addEvidence(ev, 'reset-password', `${path}: reset form`);
          for (const sig of TEXT_SIGNALS) {
            const hits = s.texts.filter((t) => sig.re.test(t.text));
            for (const h of hits.slice(0, MAX_EVIDENCE_PER_SIGNAL)) addEvidence(ev, sig.module, `${path}: ${h.kind} '${h.text}'`);
          }
          if ([...ev.values()].reduce((n, l) => n + l.length, 0) === before) {
            warnings.push(`no auth signals found on ${kind} page ${path}`);
          }
        } finally {
          await page.close();
        }
      }
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

export async function detectAuth(ctx: Ctx): Promise<AuthDetectData> {
  const ev: Evidence = new Map();
  const warnings: string[] = [];
  await uiEvidence(ctx, ev, warnings);
  const uiSeen = new Set(ev.keys());
  await supabaseEvidence(ctx.projectDir, ev);
  for (const [name, list] of ev) {
    if (!uiSeen.has(name)) list[0] = `${list[0]} (code only, not seen in UI)`;
  }
  const deps = await packageEvidence(ctx.projectDir);
  const modules: AuthModule[] = [...ev.entries()].map(([name, evidence]) => ({
    name,
    confirmed: false,
    evidence: [...evidence, ...deps],
  }));
  return { modules, warnings };
}

async function latestDetected(runDir: string): Promise<AuthModule[]> {
  try {
    const res = JSON.parse(await readFile(join(runDir, 'results', 'auth-detect.json'), 'utf8')) as ScanResult;
    return (res.data as AuthDetectData | undefined)?.modules ?? [];
  } catch {
    return [];
  }
}

async function confirm(args: ParsedArgs, list: string): Promise<void> {
  const requested = [...new Set(list.split(',').map((n) => n.trim()).filter(Boolean))];
  if (!requested.length) throw new UsageError('no modules given');
  const unknown = requested.filter((n) => !(MODULE_NAMES as readonly string[]).includes(n));
  if (unknown.length) {
    throw new UsageError(`Unknown auth module(s): ${unknown.join(', ')}. Valid: ${MODULE_NAMES.join(', ')}`);
  }
  const detected = args.run ? await latestDetected((await openRun(args.project, args.run)).runDir) : [];
  const file = join(args.project, '.qa', 'config.json');
  const raw = JSON.parse(await readFile(file, 'utf8')) as { auth?: Record<string, unknown> };
  const modules: AuthModule[] = (requested as AuthModuleName[]).map((name) => {
    const found = detected.find((m) => m.name === name);
    return { name, confirmed: true, evidence: found?.evidence.length ? found.evidence : ['confirmed by user'] };
  });
  raw.auth = { ...raw.auth, modules };
  await writeFile(file, JSON.stringify(raw, null, 2));
  console.log(JSON.stringify({ confirmed: modules.map((m) => m.name) }));
}

export async function run(args: ParsedArgs): Promise<void> {
  const flag = args.flags.confirm;
  if (flag !== undefined) {
    if (typeof flag !== 'string') throw new UsageError('--confirm requires a comma-separated list of modules');
    await confirm(args, flag);
    return;
  }
  if (!args.run) throw new Error('--run <id> is required');
  const ctx = await openRun(args.project, args.run);
  const result = await runScan('auth-detect', ctx, async (c) => ({ findings: [], data: await detectAuth(c) }));
  const d = result.data as AuthDetectData | undefined;
  console.log(JSON.stringify({
    status: result.status,
    ...(result.error ? { error: result.error } : {}),
    modules: (d?.modules ?? []).map((m) => ({ name: m.name, evidence: m.evidence })),
    warnings: d?.warnings ?? [],
  }));
}
