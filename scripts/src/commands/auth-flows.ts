import type { Browser, BrowserContext, Locator, Page } from 'playwright';
import { UsageError, type ParsedArgs } from '../cli.js';
import { can, readApproval, recordCreated, testLabel, type Approval } from '../lib/approval.js';
import {
  Findings, attemptLogin, fillRequired, generatePassword, hasCaptcha, leftLogin, loginLike, passwordField, passwordFields, screenshot, settle,
  structuralChecks, submitButton, userField, validationMessages, visibleError, type PageKind,
} from '../lib/auth-checks.js';
import { launchBrowser } from '../lib/browser.js';
import type { AuthModuleName } from '../lib/config.js';
import { extractFirstLink, latestMessageTo } from '../lib/mailpit.js';
import { runScan } from '../lib/result.js';
import { openRun, type Ctx } from '../lib/run.js';

export type AuthFlowsData = {
  tested: AuthModuleName[];
  skipped: { module: AuthModuleName; reason: string }[];
  manual: string[];
};

const NAV_TIMEOUT_MS = 15_000;
const PASSWORD_MANAGER_NOTE = "A real password manager's save/fill prompt was not tested; try it by hand in Chrome, Safari and 1Password.";
/** Sets the value without key events and fires input/change, like browser autofill. */
const autofill = (loc: Locator, value: string) =>
  loc.evaluate((el, v) => {
    (el as HTMLInputElement).value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);

type Account = { email: string; password: string };

class Runner {
  readonly out = new Findings('AF');
  readonly data: AuthFlowsData = { tested: [], skipped: [], manual: [] };
  private approval!: Approval;
  private readonly base: string;
  private readonly creds: Account | null;
  private readonly roleHome?: string;
  /** Throwaway account created by the signup step; the reset step may change this account's password. */
  private account: Account | null = null;

  constructor(private ctx: Ctx, private browser: Browser) {
    this.base = ctx.config.baseUrl;
    const role = ctx.config.roles.find((r) => r.auth === 'ui-form' && r.usernameEnv && r.passwordEnv && ctx.secrets[r.usernameEnv] && ctx.secrets[r.passwordEnv]);
    this.creds = role ? { email: ctx.secrets[role.usernameEnv!], password: ctx.secrets[role.passwordEnv!] } : null;
    this.roleHome = role?.home;
  }

  private get pages() { return this.ctx.config.auth.pages; }
  private url = (p: string) => new URL(p, this.base).href;
  private path = (p: string) => new URL(p, this.base).pathname;

  /** Runs `fn` in a fresh anonymous context; always closes it. */
  private async withPage<T>(fn: (page: Page, context: BrowserContext) => Promise<T>): Promise<T> {
    const context = await this.browser.newContext({ ignoreHTTPSErrors: this.ctx.env === 'local' });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      page.setDefaultNavigationTimeout(NAV_TIMEOUT_MS);
      return await fn(page, context);
    } finally {
      await context.close();
    }
  }

  private gate(module: AuthModuleName, action: 'create' | 'edit'): boolean {
    const g = can(this.ctx, this.approval, action);
    if (!g.ok) this.data.skipped.push({ module, reason: g.reason });
    return g.ok;
  }

  async run(): Promise<void> {
    this.approval = await readApproval(this.ctx.runDir);
    const confirmed = new Set(this.ctx.config.auth.modules.filter((m) => m.confirmed).map((m) => m.name));
    const need = (module: AuthModuleName, page: keyof Ctx['config']['auth']['pages'] | null): boolean => {
      if (!confirmed.has(module)) return false;
      if (page && !this.pages[page]) {
        this.data.skipped.push({ module, reason: `auth.pages.${page} is not set in config` });
        return false;
      }
      return true;
    };
    if (need('email-password', 'login')) { await this.loginChecks(); this.data.tested.push('email-password'); }
    if (need('signup', 'signup')) { await this.signupChecks(); this.data.tested.push('signup'); }
    if (need('reset-password', 'reset')) { await this.resetChecks(); this.data.tested.push('reset-password'); }
    if (need('remember-me', 'login')) { await this.rememberMe(); this.data.tested.push('remember-me'); }
    if (need('logout', 'login')) { await this.logout(); this.data.tested.push('logout'); }
    for (const m of confirmed) {
      const done = this.data.tested.includes(m) || this.data.skipped.some((s) => s.module === m);
      if (!done) this.data.manual.push(`${m}: no automated check; test it by hand`);
    }
  }

  // --- login ---------------------------------------------------------------------------------------------

  private async loginChecks(): Promise<void> {
    const loginPath = this.pages.login!;
    const loginUrl = this.url(loginPath);
    this.data.manual.push(PASSWORD_MANAGER_NOTE);
    let toggled = false;
    let wrongText = '';
    await this.withPage(async (page) => {
      await page.goto(loginUrl);
      const s = await structuralChecks(this.ctx, page, 'login', this.out);
      if (!s) this.data.manual.push('Login: no password field on the first screen (multi-step login?); structural checks skipped');
      toggled = s?.toggled ?? false;
      if (!this.creds) return;
      // Wrong password for a real account (toggle left on, to see whether visibility resets after submit).
      await attemptLogin(page, this.creds.email, `wrong-${generatePassword()}`);
      wrongText = await visibleError(page, [this.creds.email]);
      if (toggled) {
        const stillText = await page.locator('[data-qa-pw="0"]').evaluate((el) => (el as HTMLInputElement).type).catch(() => null);
        if (stillText === 'text') {
          this.out.add({
            title: 'Login: password visibility does not reset after a failed submit', severity: 'P3', route: loginPath,
            steps: [`Open ${loginPath}`, 'Click the show password toggle', 'Submit a wrong password'],
            expected: 'The password field returns to type=password after submit', actual: 'The password is still shown in plain text',
            suggestedFix: 'Reset the field to type=password when the form is submitted.',
          });
        }
      }
    });
    if (!this.creds) {
      this.data.manual.push('Login: no ui-form role with credentials in .qa/.env; autofill and error-message checks skipped');
      return;
    }
    const stranger = `${testLabel(this.ctx.runId)}-nobody@example.test`;
    const unknownText = await this.withPage(async (page) => {
      await page.goto(loginUrl);
      await attemptLogin(page, stranger, `wrong-${generatePassword()}`);
      return visibleError(page, [stranger]);
    });
    if (wrongText !== unknownText) {
      this.out.add({
        title: 'Login: login error reveals whether an account exists', severity: 'P2', route: loginPath,
        steps: [`Open ${loginPath}`, 'Submit a real email with a wrong password', 'Submit an unknown email'],
        expected: 'The same error message for both attempts',
        actual: `Wrong password: "${wrongText.slice(0, 120)}"; unknown email: "${unknownText.slice(0, 120)}"`,
        suggestedFix: 'Return one generic message such as "Invalid email or password".', tags: ['auth', 'enumeration'],
      });
    }
    await this.autofillLogin(loginPath, loginUrl);
  }

  /** Sets the values the way browser autofill does (no key events), then submits. */
  private async autofillLogin(loginPath: string, loginUrl: string): Promise<void> {
    const creds = this.creds!;
    await this.withPage(async (page) => {
      await page.goto(loginUrl);
      await autofill(await userField(page), creds.email);
      await autofill(passwordField(page), creds.password);
      await submitButton(page).click();
      await settle(page);
      if (await leftLogin(page, this.path(loginPath))) return;
      const shot = await screenshot(this.ctx, page, 'auth-login-autofill');
      this.out.add({
        title: 'Login: login breaks with browser/password-manager autofill', severity: 'P1', route: loginPath,
        steps: [`Open ${loginPath}`, 'Set the email and password by script without key events (as autofill does)', 'Submit'],
        expected: 'Login succeeds when the fields were filled without typing',
        actual: 'login breaks with browser/password-manager autofill: the form stayed on the login page',
        suggestedFix: 'Read the field values on submit instead of tracking keydown/keyup state; listen to input and change events.',
        screenshots: [shot], tags: ['auth', 'autofill'],
      });
    });
  }

  // --- signup --------------------------------------------------------------------------------------------

  private async signupChecks(): Promise<void> {
    const signupPath = this.pages.signup!;
    const signupUrl = this.url(signupPath);
    const seen = await this.withPage(async (page) => {
      await page.goto(signupUrl);
      return { info: await structuralChecks(this.ctx, page, 'signup', this.out), captcha: await hasCaptcha(page) };
    });
    if (!this.gate('signup', 'create')) return;
    if (seen.captcha) {
      this.data.manual.push('signup has a CAPTCHA; complete it manually');
      return;
    }
    const label = testLabel(this.ctx.runId);
    if (seen.info && seen.info.info.fields.length >= 2) await this.mismatchCheck(signupPath, signupUrl, `${label}-mismatch@example.test`);
    const email = `${label}@example.test`;
    const password = generatePassword();
    const since = Date.now();
    await this.withPage(async (page) => {
      let serverError: number | null = null;
      let pageError: string | null = null;
      page.on('response', (r) => { if (r.status() >= 500 && r.request().method() !== 'GET') serverError = r.status(); });
      page.on('pageerror', (e) => { pageError = e.message.split('\n')[0]; });
      await page.goto(signupUrl);
      const before = new URL(page.url()).pathname;
      await fillRequired(page, this.ctx.runId);
      await (await userField(page)).fill(email);
      const pws = passwordFields(page);
      for (let i = 0; i < (await pws.count()); i++) await pws.nth(i).fill(password);
      await submitButton(page).click();
      await settle(page);
      const body = await page.locator('body').innerText();
      const pending = /check your (e-?mail|inbox)|verify your|confirmation (e-?mail|link)/i.test(body);
      const moved = new URL(page.url()).pathname !== before || !(await page.locator('input[type=password]:visible').count());
      if ((moved || pending) && serverError === null && pageError === null) {
        await recordCreated(this.ctx, { kind: 'user', label: email, locator: email, via: 'ui' });
        if (!pending) { this.account = { email, password }; return; }
        await this.verifyByMail(email, password, since);
        return;
      }
      const msgs = await validationMessages(page);
      const shot = await screenshot(this.ctx, page, 'auth-signup-failed');
      const hard = serverError !== null || pageError !== null;
      this.out.add({
        title: hard ? 'Signup: the server or page failed on submit' : 'Signup: signup did not complete (unverified, needs a check)',
        severity: 'P1', route: signupPath, verified: hard,
        steps: [`Open ${signupPath}`, `Fill the required fields, ${email} and a strong password (confirm too)`, 'Submit'],
        expected: 'The account is created (or a verification email is sent) and the page moves on',
        actual: hard ? `${serverError !== null ? `HTTP ${serverError} on submit` : `Uncaught page error: ${pageError}`}` : `The form stayed on the page. Messages: "${msgs.slice(0, 200)}"`,
        screenshots: [shot],
      });
    });
  }

  /** Signup said "check your email": follow the verification link via the mail catcher, or leave it to a human. */
  private async verifyByMail(email: string, password: string, since: number): Promise<void> {
    const mailpit = this.ctx.config.auth.mailpitUrl;
    if (!mailpit) {
      this.data.manual.push('signup: the app asked to verify the email; set auth.mailpitUrl or verify the test account by hand');
      return;
    }
    const msg = await latestMessageTo(mailpit, email, since);
    const link = msg ? extractFirstLink(msg.html, this.base) : null;
    if (!link) {
      this.data.manual.push('signup: verification email or link not found in the mail catcher; verify the test account by hand');
      return;
    }
    await this.withPage(async (page) => { await page.goto(link); await settle(page); });
    this.account = { email, password };
  }

  /** Different values in password and confirm must be blocked. Not blocked means an account was created. */
  private async mismatchCheck(signupPath: string, signupUrl: string, email: string): Promise<void> {
    await this.withPage(async (page) => {
      await page.goto(signupUrl);
      const before = new URL(page.url()).pathname;
      await (await userField(page)).fill(email);
      const pws = passwordFields(page);
      await pws.nth(0).fill(generatePassword());
      await pws.nth(1).fill(generatePassword());
      await submitButton(page).click();
      await settle(page);
      const blocked = new URL(page.url()).pathname === before && (await page.locator('input[type=password]:visible').count()) >= 2;
      if (blocked) return;
      await recordCreated(this.ctx, { kind: 'user', label: email, locator: email, via: 'ui' });
      const shot = await screenshot(this.ctx, page, 'auth-signup-mismatch');
      this.out.add({
        title: 'Signup: mismatched confirm password is not blocked', severity: 'P1', route: signupPath,
        steps: [`Open ${signupPath}`, 'Enter different values in password and confirm password', 'Submit'],
        expected: 'The form refuses to submit and shows an error', actual: 'The form was accepted (an account was created)',
        suggestedFix: 'Compare the two values on the client and again on the server.', screenshots: [shot],
      });
    });
  }

  // --- reset password ------------------------------------------------------------------------------------

  private async resetChecks(): Promise<void> {
    const resetPath = this.pages.reset!;
    const resetUrl = this.url(resetPath);
    await this.withPage(async (page) => {
      await page.goto(resetUrl);
      await structuralChecks(this.ctx, page, 'reset', this.out);
    });
    if (!this.gate('reset-password', 'edit')) return;
    const mailpit = this.ctx.config.auth.mailpitUrl;
    if (!mailpit) {
      this.data.manual.push('reset-password: set auth.mailpitUrl to test the emailed reset link automatically; test it by hand');
      return;
    }
    if (!this.account) {
      this.data.manual.push('reset-password: no throwaway account (needs the signup step approved and passing); the reset email flow was not run');
      return;
    }
    const { email, password: oldPassword } = this.account;
    const newPassword = generatePassword();
    const since = Date.now();
    await this.withPage(async (page) => {
      await page.goto(resetUrl);
      await (await userField(page)).fill(email);
      await submitButton(page).click();
      await settle(page);
    });
    const msg = await latestMessageTo(mailpit, email, since);
    const steps = [`Request a reset for ${email} at ${resetPath}`, 'Open the emailed link'];
    if (!msg) {
      this.out.add({ title: 'Reset password: no reset email arrived within 15s', severity: 'P1', route: resetPath, steps, expected: 'A reset email in Mailpit', actual: 'No message addressed to the test account' });
      return;
    }
    const link = extractFirstLink(msg.html, this.base);
    if (!link) {
      this.out.add({ title: 'Reset password: the reset email has no link', severity: 'P1', route: resetPath, steps, expected: 'A reset link in the email', actual: 'No http(s) link found in the email HTML' });
      return;
    }
    await this.withPage(async (page) => {
      await page.goto(link);
      await structuralChecks(this.ctx, page, 'reset', this.out);
      const pws = passwordFields(page);
      for (let i = 0; i < (await pws.count()); i++) await pws.nth(i).fill(newPassword);
      await submitButton(page).click();
      await settle(page);
    });
    const second = await this.withPage(async (page) => {
      const res = await page.goto(link);
      const usable = (res?.status() ?? 0) < 400 && (await page.locator('input[type=password]:visible').count()) > 0
        && !/invalid|expired|already|used/i.test(await visibleError(page));
      return usable ? await screenshot(this.ctx, page, 'auth-reset-reuse') : null;
    });
    if (second) {
      this.out.add({
        title: 'Reset password: the reset link can be used a second time', severity: 'P1', route: resetPath, steps: [...steps, 'Open the same link again'],
        expected: 'The link is rejected once it has been used', actual: 'The new-password form opened again', screenshots: [second],
        suggestedFix: 'Invalidate the token when the password is changed.',
      });
    }
    const loginPath = this.pages.login;
    if (!loginPath) {
      this.data.manual.push('reset-password: set auth.pages.login to verify the new password works and the old one does not');
      return;
    }
    const tryLogin = (password: string) => this.withPage(async (page) => {
      await page.goto(this.url(loginPath));
      await attemptLogin(page, email, password);
      return leftLogin(page, this.path(loginPath));
    });
    if (!(await tryLogin(newPassword))) {
      this.out.add({ title: 'Reset password: the new password does not work', severity: 'P1', route: loginPath, steps: [...steps, 'Choose a new password', 'Log in with it'], expected: 'Login succeeds with the new password', actual: 'Login failed' });
    }
    if (await tryLogin(oldPassword)) {
      this.out.add({
        title: 'Reset password: the old password still works after a reset', severity: 'P0', route: loginPath,
        steps: [...steps, 'Choose a new password', 'Log in with the old one'], expected: 'The old password is rejected', actual: 'Login with the old password succeeded',
        suggestedFix: 'Replace the stored password hash on reset and revoke existing sessions.', tags: ['auth', 'security'],
      });
    }
  }

  // --- remember me / logout -------------------------------------------------------------------------------

  /** Logs in (optionally ticking remember me) in a fresh context; returns the logged-in page or null. */
  private async loggedIn(remember?: boolean): Promise<{ page: Page; context: BrowserContext } | null> {
    const loginPath = this.pages.login!;
    const context = await this.browser.newContext({ ignoreHTTPSErrors: this.ctx.env === 'local' });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await page.goto(this.url(loginPath));
    if (remember !== undefined && !(await page.getByLabel(/remember me|keep me (signed|logged) in/i).count())) {
      await context.close();
      return null;
    }
    await attemptLogin(page, this.creds!.email, this.creds!.password, remember);
    if (await leftLogin(page, this.path(loginPath))) return { page, context };
    await context.close();
    return null;
  }

  private async rememberMe(): Promise<void> {
    if (!this.creds) { this.data.manual.push('remember-me: no ui-form role with credentials; test it by hand'); return; }
    const loginPath = this.pages.login!;
    const home = this.roleHome ?? '/dashboard';
    for (const tick of [true, false]) {
      const s = await this.loggedIn(tick);
      if (!s) { this.data.manual.push(`remember-me: could not log in with the box ${tick ? 'ticked' : 'cleared'}; test it by hand`); continue; }
      try {
        // Emulate closing the browser: session cookies (expires -1) do not survive.
        const state = await s.context.storageState();
        state.cookies = state.cookies.filter((c) => c.expires !== -1);
        const reopened = await this.browser.newContext({ ignoreHTTPSErrors: this.ctx.env === 'local', storageState: state });
        try {
          const page = await reopened.newPage();
          await page.goto(this.url(home));
          const persisted = !loginLike(new URL(page.url()).pathname, loginPath);
          if (persisted !== tick) {
            const shot = await screenshot(this.ctx, page, `auth-remember-${tick ? 'on' : 'off'}`);
            this.out.add({
              title: tick ? 'Remember me: the session is lost after the browser restarts' : 'Remember me: the session persists although the box was not ticked',
              severity: 'P2', route: home,
              steps: [`Log in at ${loginPath} with remember me ${tick ? 'ticked' : 'cleared'}`, 'Save the browser state, drop session cookies, open a new browser context', `Open ${home}`],
              expected: tick ? 'Still logged in' : 'Logged out', actual: tick ? 'Sent back to the login page' : 'Still logged in',
              screenshots: [shot], tags: ['auth', 'session'],
            });
          }
        } finally {
          await reopened.close();
        }
      } finally {
        await s.context.close();
      }
    }
  }

  private async logout(): Promise<void> {
    if (!this.creds) { this.data.manual.push('logout: no ui-form role with credentials; test it by hand'); return; }
    const loginPath = this.pages.login!;
    const s = await this.loggedIn();
    if (!s) { this.data.manual.push('logout: could not log in; test it by hand'); return; }
    try {
      const { page } = s;
      const privatePath = new URL(page.url()).pathname;
      const control = page.getByRole('link', { name: /log ?out|sign ?out/i }).or(page.getByRole('button', { name: /log ?out|sign ?out/i })).first();
      if (!(await control.count())) { this.data.manual.push(`logout: no log out control found on ${privatePath}; test it by hand`); return; }
      await control.click();
      await settle(page);
      await page.goBack();
      await settle(page);
      const here = new URL(page.url()).pathname;
      const showsLogin = loginLike(here, loginPath) || (await page.locator('input[type=password]:visible').count()) > 0;
      if (here === privatePath && !showsLogin) {
        const shot = await screenshot(this.ctx, page, 'auth-logout-back');
        this.out.add({
          title: 'Logout: private content is visible after pressing Back', severity: 'P1', route: privatePath,
          steps: ['Log in', `Open ${privatePath}`, 'Log out', 'Press the browser Back button'],
          expected: 'The login page, not the private page', actual: `${privatePath} is shown again`,
          suggestedFix: 'Send Cache-Control: no-store on private pages and invalidate the session server side.', screenshots: [shot], tags: ['auth', 'session'],
        });
      }
    } finally {
      await s.context.close();
    }
  }
}

export async function authFlows(ctx: Ctx, browser?: Browser) {
  const own = !browser;
  const b = browser ?? (await launchBrowser());
  try {
    const r = new Runner(ctx, b);
    await r.run();
    return { findings: r.out.list, data: r.data };
  } finally {
    if (own) await b.close();
  }
}

export async function run(args: ParsedArgs): Promise<void> {
  if (!args.run) throw new UsageError('--run <id> is required');
  const ctx = await openRun(args.project, args.run);
  const result = await runScan('auth-flows', ctx, (c) => authFlows(c));
  const d = result.data as AuthFlowsData | undefined;
  console.log(JSON.stringify({
    status: result.status,
    ...(result.error ? { error: result.error } : {}),
    findings: result.findings.length,
    tested: d?.tested ?? [],
    skipped: d?.skipped ?? [],
    manual: d?.manual.length ?? 0,
  }));
}
