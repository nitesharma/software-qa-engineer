import { randomInt } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Locator, Page } from 'playwright';
import type { Category, Finding, Severity } from './result.js';
import type { Ctx } from './run.js';

export type PageKind = 'login' | 'signup' | 'reset';
export const KIND_LABEL: Record<PageKind, string> = { login: 'Login', signup: 'Signup', reset: 'Reset password' };

export type PageInfo = {
  fields: { i: number; inForm: boolean; autocomplete: string | null }[];
  user: { autocomplete: string | null } | null;
  toggle: { name: string; tabbable: boolean } | null;
};

/** Path or title of a page that says access is refused. */
export const FORBIDDEN = /403|forbidden|unauthori[sz]ed|access denied|not allowed/i;

const LOGIN_LIKE = /login|signin|sign-in/i;
/** True when `pathname` is the configured login page or looks like one. */
export function loginLike(pathname: string, loginPath?: string): boolean {
  return (!!loginPath && pathname === new URL(loginPath, 'http://x').pathname) || LOGIN_LIKE.test(pathname);
}

// Evaluated as a string so no bundler helper leaks into the page. Marks the password fields (data-qa-pw) and toggle (data-qa-toggle).
const INSPECT_SCRIPT = String.raw`(() => {
  const vis = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const clean = (t) => (t || '').replace(/\s+/g, ' ').trim();
  const nameOf = (el) => {
    const aria = el.getAttribute('aria-label');
    if (aria && clean(aria)) return clean(aria);
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const t = clean(by.split(/\s+/).map((id) => { const n = document.getElementById(id); return n ? n.textContent : ''; }).join(' '));
      if (t) return t;
    }
    if (el.tagName !== 'INPUT') { const own = clean(el.textContent); if (own) return own; }
    if (el.labels && el.labels[0]) return clean(el.labels[0].textContent);
    return clean(el.getAttribute('title'));
  };
  const pws = Array.from(document.querySelectorAll('input[type=password]')).filter(vis);
  pws.forEach((el, i) => el.setAttribute('data-qa-pw', String(i)));
  const fields = pws.map((el, i) => ({ i, inForm: !!el.closest('form'), autocomplete: el.getAttribute('autocomplete') }));
  let user = null;
  if (pws.length) {
    const first = pws[0];
    const cands = Array.from(document.querySelectorAll('input')).filter((el) => vis(el) && ['', 'text', 'email', 'tel'].includes((el.getAttribute('type') || '').toLowerCase()));
    const before = cands.filter((c) => c.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING);
    const u = before.length ? before[before.length - 1] : cands[0];
    if (u) user = { autocomplete: u.getAttribute('autocomplete') };
  }
  const explicit = /(show|hide|reveal|toggle|view).{0,20}(password|pwd)|(password|pwd).{0,20}(visib|show|hide)/i;
  const loose = /show|hide|reveal|visib|unmask/i;
  const isCtl = (el) => (el.tagName === 'BUTTON' && el.type !== 'submit' && el.type !== 'reset') || el.getAttribute('role') === 'button' || (el.tagName === 'INPUT' && el.type === 'checkbox');
  const SEL = 'button, [role=button], input[type=checkbox]';
  let toggle = null;
  let name = '';
  const consider = (el, near) => {
    if (toggle || !vis(el) || !isCtl(el)) return;
    const n = nameOf(el);
    if (explicit.test(n) || (near && (loose.test(n) || (!n && el.tagName !== 'INPUT')))) { toggle = el; name = n; }
  };
  pws.forEach((pw) => {
    let c = pw.parentElement;
    for (let d = 0; d < 2 && c && !toggle; d++, c = c.parentElement) c.querySelectorAll(SEL).forEach((el) => consider(el, true));
  });
  if (!toggle && pws.length) document.querySelectorAll(SEL).forEach((el) => consider(el, false));
  if (toggle) toggle.setAttribute('data-qa-toggle', '1');
  return { fields, user, toggle: toggle ? { name, tabbable: toggle.tabIndex >= 0 && !toggle.disabled } : null };
})()`;

export async function inspectPage(page: Page): Promise<PageInfo> {
  return (await page.evaluate(INSPECT_SCRIPT)) as PageInfo;
}

/** Clicks the marked toggle and reports whether the first password field's type changed to text. Leaves it toggled. */
export async function clickToggle(page: Page): Promise<boolean> {
  const field = page.locator('[data-qa-pw="0"]');
  const before = await field.evaluate((el) => (el as HTMLInputElement).type);
  await page.locator('[data-qa-toggle="1"]').click({ timeout: 3_000 });
  const after = await field.evaluate((el) => (el as HTMLInputElement).type);
  return before === 'password' && after === 'text';
}

export type Draft = {
  title: string;
  severity: Severity;
  category?: Category;
  route?: string;
  steps: string[];
  expected: string;
  actual: string;
  suggestedFix?: string;
  screenshots?: string[];
  tags?: string[];
  verified?: boolean;
};

/** Collects findings with sequential ids. `verified` defaults to true (reproduced in a browser); a draft sets it to false when it could not be confirmed. */
export class Findings {
  list: Finding[] = [];
  constructor(private prefix: string, private defaultCategory: Category = 'auth') {}
  add(d: Draft): Finding {
    const f: Finding = {
      id: `${this.prefix}-${String(this.list.length + 1).padStart(3, '0')}`,
      title: d.title,
      severity: d.severity,
      category: d.category ?? this.defaultCategory,
      verified: d.verified ?? true,
      ...(d.route ? { route: d.route } : {}),
      steps: d.steps,
      expected: d.expected,
      actual: d.actual,
      evidence: d.screenshots ? { screenshots: d.screenshots } : {},
      ...(d.suggestedFix ? { suggestedFix: d.suggestedFix } : {}),
      tags: d.tags ?? ['auth'],
    };
    this.list.push(f);
    return f;
  }
}

/** Saves a screenshot under runDir/evidence and returns its run-relative path. */
export async function screenshot(ctx: Ctx, page: Page, name: string): Promise<string> {
  const rel = join('evidence', `${name.replace(/[^\w.-]+/g, '-')}.png`);
  await mkdir(join(ctx.runDir, 'evidence'), { recursive: true });
  await page.screenshot({ path: join(ctx.runDir, rel) });
  return rel;
}

/** Static structural checks on a page with a password field. Returns null when the page has none. */
export async function structuralChecks(ctx: Ctx, page: Page, kind: PageKind, out: Findings): Promise<{ info: PageInfo; toggled: boolean } | null> {
  const info = await inspectPage(page);
  if (!info.fields.length) return null;
  const label = KIND_LABEL[kind];
  const route = new URL(page.url()).pathname;
  const steps = [`Open ${route}`];
  const drafts: Draft[] = [];
  const add = (title: string, severity: Severity, expected: string, actual: string, suggestedFix?: string) =>
    drafts.push({ title: `${label}: ${title}`, severity, route, steps, expected, actual, suggestedFix, tags: ['auth', 'structure'] });

  if (kind !== 'login' && info.fields.length < 2) {
    add('no confirm password field', 'P2', 'A second "confirm password" field so typos are caught', 'Only one password field is present', 'Add a confirm password field and block submit when the values differ.');
  }

  let toggled = false;
  if (!info.toggle) {
    add('no show/hide password toggle', 'P3', 'A control to reveal and hide the password', 'No show/hide control found next to the password field', 'Add a button with aria-label "Show password" that switches the input between type=password and type=text.');
  } else {
    try { toggled = await clickToggle(page); } catch { toggled = false; }
    if (!toggled) add('show/hide toggle does not switch the field type', 'P2', 'Activating the toggle changes the password input to type=text', 'The password input type did not change', 'Make the toggle set input.type to "text" and back.');
    if (!info.toggle.name) add('show/hide toggle has no accessible name', 'P2', 'The toggle has an accessible name such as "Show password"', 'The toggle has no text, aria-label or title', 'Add aria-label="Show password" (and update it when toggled).');
    if (!info.toggle.tabbable) add('show/hide toggle is not keyboard reachable', 'P2', 'The toggle can be focused with the Tab key', 'The toggle has tabindex < 0 or is disabled', 'Use a real <button> without negative tabindex.');
  }

  if (info.fields.some((f) => !f.inForm)) {
    add('password field outside a form', 'P3', 'Password fields live inside a <form> so browsers and password managers detect them', 'At least one password input is not inside a <form>', 'Wrap the inputs and submit button in a <form>.');
  }

  const want = kind === 'login' ? 'current-password' : 'new-password';
  const ac = (v: string | null) => (v ?? '').trim().toLowerCase();
  if (info.fields.some((f) => ac(f.autocomplete) === 'off')) {
    add('password field uses autocomplete=off', 'P2', `autocomplete="${want}" so password managers can fill or suggest passwords`, 'A password field has autocomplete="off"', `Use autocomplete="${want}".`);
  }
  if (info.fields.some((f) => ac(f.autocomplete) !== 'off' && !ac(f.autocomplete).split(/\s+/).includes(want))) {
    add(`password field should use autocomplete="${want}"`, 'P3', `autocomplete="${want}"`, `autocomplete is ${info.fields.map((f) => JSON.stringify(f.autocomplete)).join(', ')}`, `Set autocomplete="${want}".`);
  }
  if (info.user && !/\b(username|email)\b/.test(ac(info.user.autocomplete))) {
    add('email/username field should use autocomplete="username" or "email"', 'P3', 'autocomplete="username" or "email" on the account field', `autocomplete is ${JSON.stringify(info.user.autocomplete)}`, 'Set autocomplete="username" (login) or "email".');
  }

  if (drafts.length) {
    const shot = await screenshot(ctx, page, `auth-${kind}-structure`);
    for (const d of drafts) out.add({ ...d, screenshots: [shot] });
  }
  return { info, toggled };
}

// --- shared page helpers -------------------------------------------------------------------------------------

/** The account field: an email input or username-autocomplete input if there is one, else the first text input. */
export async function userField(page: Page): Promise<Locator> {
  for (const sel of ['input[type=email]', 'input[autocomplete~=username], input[autocomplete~=email]']) {
    const l = page.locator(sel);
    if (await l.count()) return l.first();
  }
  return page.locator('input[type=text], input:not([type])').first();
}
export const passwordField = (page: Page): Locator => page.locator('[data-qa-pw="0"], input[type=password]').first();

/** Every password field, including ones a show/hide toggle has switched to type=text. */
export const passwordFields = (page: Page): Locator => page.locator('input[data-qa-pw], input[type=password]');

export function submitButton(page: Page): Locator {
  const explicit = page.locator('button[type=submit], input[type=submit]');
  return explicit.or(page.getByRole('button', { name: /log ?in|sign ?in|sign ?up|register|create|continue|submit|send|reset|save/i })).first();
}

/** Waits for the page to finish loading and (briefly) for the network to go quiet. */
export async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('load').catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => {});
}

/** Fills the account and password fields the way a test (not a password manager) would, then submits. */
export async function attemptLogin(page: Page, email: string, password: string, remember?: boolean): Promise<void> {
  await (await userField(page)).fill(email);
  await passwordField(page).fill(password);
  if (remember !== undefined) {
    const box = page.getByLabel(/remember me|keep me (signed|logged) in/i);
    if (await box.count()) await box.first().setChecked(remember);
  }
  await submitButton(page).click();
  await settle(page);
}

/**
 * True when the browser really is logged in after a login/signup submit. With `home` (a private page) it opens that
 * page in a new tab of the same context and requires that it does not bounce to a login-like path. Without `home`
 * the current page must be off any login-like path and show no password field.
 */
export async function isLoggedIn(page: Page, ctx: Ctx, home?: string): Promise<boolean> {
  const loginPath = ctx.config.auth.pages.login;
  const clean = async (p: Page) => !loginLike(new URL(p.url()).pathname, loginPath) && (await p.locator('input[type=password]:visible').count()) === 0;
  if (!home) return clean(page);
  const p = await page.context().newPage();
  try {
    const res = await p.goto(new URL(home, ctx.config.baseUrl).href);
    if (!res || res.status() >= 400) return false; // 401/403 without a redirect
    await settle(p); // an SPA guard may redirect on the client after load
    if (FORBIDDEN.test(`${new URL(p.url()).pathname} ${await p.title()}`)) return false;
    return await clean(p);
  } catch {
    return false;
  } finally {
    await p.close();
  }
}

/** Visible error/alert text, or the whole body text when nothing looks like an error. Given emails are masked. */
export async function visibleError(page: Page, mask: string[] = []): Promise<string> {
  const alerts = page.locator('[role=alert], [aria-live=assertive], .error, .alert, [class*=error i]').filter({ visible: true });
  let text = (await alerts.count()) ? (await alerts.allInnerTexts()).join(' ') : await page.locator('body').innerText();
  for (const m of mask) text = text.split(m).join('<email>');
  return text.replace(/\s+/g, ' ').trim();
}

const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnpqrstuvwxyz';
const DIGITS = '23456789';
const SYMBOLS = '!@#$%^&*-_=+';

/** 20 random characters with upper, lower, digit and symbol. Never log or store it. */
export function generatePassword(): string {
  const pick = (s: string) => s[randomInt(s.length)];
  const all = UPPER + LOWER + DIGITS + SYMBOLS;
  const chars = [pick(UPPER), pick(LOWER), pick(DIGITS), pick(SYMBOLS), ...Array.from({ length: 16 }, () => pick(all))];
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

const CAPTCHA_SCRIPT = `!!document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare.com/turnstile"], script[src*="recaptcha"], script[src*="hcaptcha"], script[src*="challenges.cloudflare.com/turnstile"], [class*="captcha" i], [id*="captcha" i]')`;

/** True when the page carries a CAPTCHA (reCAPTCHA, hCaptcha, Turnstile or a captcha-named element). */
export async function hasCaptcha(page: Page): Promise<boolean> {
  return (await page.evaluate(CAPTCHA_SCRIPT)) as boolean;
}

/** Fills every visible required / aria-required field (except email and password, which callers fill) with a valid dummy value. */
export async function fillRequired(page: Page, runId: string): Promise<void> {
  const els = page.locator('input[required], select[required], textarea[required], [aria-required="true"]');
  const n = await els.count();
  for (let i = 0; i < n; i++) {
    const el = els.nth(i);
    if (!(await el.isVisible())) continue;
    const info = await el.evaluate((e) => ({
      tag: e.tagName.toLowerCase(), type: ((e as HTMLInputElement).type || '').toLowerCase(),
      name: (e as HTMLInputElement).name || '', value: (e as HTMLInputElement).value || '',
    }));
    if (['email', 'password', 'hidden', 'file', 'submit', 'button'].includes(info.type)) continue;
    if (info.tag === 'select') {
      const v = await el.evaluate((e) => Array.from((e as HTMLSelectElement).options).find((o) => o.value && !o.disabled)?.value ?? '');
      if (v) await el.selectOption(v);
    } else if (info.type === 'checkbox') {
      await el.setChecked(true);
    } else if (info.type === 'radio') {
      const group = info.name ? page.locator(`input[type=radio][name="${info.name.replace(/"/g, '\\"')}"]`).first() : el;
      await group.check();
    } else if (!info.value) {
      const values: Record<string, string> = { tel: '5555550123', number: '1', date: '2000-01-01', url: 'https://example.test' };
      await el.fill(values[info.type] ?? `qa-test-${runId}`);
    }
  }
}

/** Messages a failed submit left behind: visible alerts plus native validation text of invalid fields. */
export async function validationMessages(page: Page): Promise<string> {
  const native = await page.evaluate(`Array.from(document.querySelectorAll('input:invalid, select:invalid, textarea:invalid')).map((e) => e.validationMessage).filter(Boolean).join('; ')`) as string;
  return `${await visibleError(page)} ${native}`.replace(/\s+/g, ' ').trim();
}

/** Strips query strings and fragments from URLs in an error message so tokens never reach results. */
export function redactUrls(msg: string): string {
  return msg
    .replace(/(https?:\/\/\S*?)[?#]\S*/g, '$1?<redacted>')
    // token-like path segments (/reset/<token>): long runs of letters, digits, - and _
    .replace(/(https?:\/\/[^\s/]+(?:\/[^\s/?#]*)*?)\/[A-Za-z0-9_-]{20,}(?=[/?\s]|$)/g, '$1/<redacted>');
}
