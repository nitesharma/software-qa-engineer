import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { run as runAuthFlows } from '../src/commands/auth-flows.js';
import { writeApproval } from '../src/lib/approval.js';
import { isLoggedIn, redactUrls } from '../src/lib/auth-checks.js';
import { launchBrowser } from '../src/lib/browser.js';
import { extractFirstLink, latestMessageTo } from '../src/lib/mailpit.js';
import type { ScanResult } from '../src/lib/result.js';
import { createRun } from '../src/lib/run.js';
import { FIXTURE_PASSWORD, fixtureState, startFixtureServer } from './fixtures/server.js';
import { makeProject, minimalConfig } from './helpers.js';

// Own fixture server (R9): these tests mutate the user store, mail store and sessions.
let server: Awaited<ReturnType<typeof startFixtureServer>>;
beforeAll(async () => { server = await startFixtureServer(); });
afterAll(async () => { await server.close(); });

const mod = (name: string, confirmed = true) => ({ name, confirmed, evidence: [] });
const ENV = `QA_USER=u@example.com\nQA_PASS=${FIXTURE_PASSWORD}\n`;
const ROLE = { name: 'user', auth: 'ui-form', usernameEnv: 'QA_USER', passwordEnv: 'QA_PASS', home: '/dashboard' };

type Data = { tested: string[]; skipped: { module: string; reason: string }[]; manual: string[] };

async function runFlows(opts: {
  pages?: Record<string, string>;
  modules: ReturnType<typeof mod>[];
  mailpit?: boolean;
  approve?: Partial<Record<'create' | 'edit' | 'security', boolean>>;
  home?: string;
  environment?: string;
}) {
  const dir = await makeProject(
    minimalConfig({
      baseUrl: server.url,
      roles: [{ ...ROLE, home: opts.home ?? ROLE.home }],
      ...(opts.environment ? { environment: opts.environment } : {}),
      auth: { pages: opts.pages ?? {}, modules: opts.modules, ...(opts.mailpit ? { mailpitUrl: `${server.url}/mailpit` } : {}) },
    }),
    { '.qa/.env': ENV },
  );
  const ctx = await createRun(dir);
  if (opts.approve) await writeApproval(ctx.runDir, { create: false, edit: false, delete: false, fuzz: false, security: false, ...opts.approve });
  await runAuthFlows({ command: 'auth-flows', project: dir, run: ctx.runId, flags: {}, positionals: [] });
  const text = await readFile(join(ctx.runDir, 'results', 'auth-flows.json'), 'utf8');
  const result = JSON.parse(text) as ScanResult;
  return { ctx, text, result, data: result.data as Data, titles: result.findings.map((f) => f.title) };
}

const has = (titles: string[], phrase: string) => titles.some((t) => t.includes(phrase));

describe('mailpit helpers', () => {
  it('extracts the first link and resolves relative ones', () => {
    expect(extractFirstLink('<p><a href="/x?a=1&amp;b=2">go</a> <a href="https://o.test/y">y</a></p>', 'https://app.test'))
      .toBe('https://app.test/x?a=1&b=2');
    expect(extractFirstLink('<p>no link</p>', 'https://app.test')).toBeNull();
  });

  it('only follows same-origin links and prefers the reset link', () => {
    const html = '<a href="https://other.example/logo">logo</a> <a href="https://app.test/about">about</a> <a href="https://app.test/reset/confirm?token=abc">reset</a>';
    expect(extractFirstLink(html, 'https://app.test')).toBe('https://app.test/reset/confirm?token=abc');
    expect(extractFirstLink('<a href="https://other.example/x">x</a>', 'https://app.test')).toBeNull();
    expect(extractFirstLink('<a href="https://app.test/about">a</a>', 'https://app.test')).toBe('https://app.test/about');
  });

  it('returns null on timeout for an address with no mail', async () => {
    expect(await latestMessageTo(`${server.url}/mailpit`, 'nobody@example.test', Date.now(), 600, 100)).toBeNull();
  });
});

describe('auth-flows structural checks', () => {
  it('flags the deliberately weak signup page', async () => {
    const { titles, result } = await runFlows({ pages: { signup: '/signup-bad' }, modules: [mod('signup')] });
    for (const phrase of ['confirm password', 'show/hide', 'autocomplete=off', 'outside a form']) {
      expect(has(titles, phrase), phrase).toBe(true);
    }
    expect(result.findings.every((f) => f.category === 'auth' && f.verified)).toBe(true);
    expect(result.findings.find((f) => f.title.includes('confirm password'))!.severity).toBe('P2');
    expect(result.findings.find((f) => f.title.includes('autocomplete=off'))!.severity).toBe('P2');
  });

  it('is quiet on the well-built signup page', async () => {
    const { titles } = await runFlows({ pages: { signup: '/signup-good' }, modules: [mod('signup')] });
    for (const phrase of ['confirm password', 'show/hide', 'autocomplete', 'outside a form']) {
      expect(has(titles, phrase), phrase).toBe(false);
    }
  });
});

describe('auth-flows login', () => {
  it('reports a P1 when login only works on keydown events (autofill)', async () => {
    const { result, data } = await runFlows({ pages: { login: '/login-keyonly' }, modules: [mod('email-password')] });
    const f = result.findings.find((x) => x.title.includes('login breaks with browser/password-manager autofill'));
    expect(f?.severity).toBe('P1');
    expect(f?.actual).toContain('login breaks with browser/password-manager autofill');
    expect(data.manual.join(' ')).toMatch(/password manager/i);
  });

  it('passes autofill and gives no account-enumeration finding on the normal login', async () => {
    const { titles } = await runFlows({ pages: { login: '/login' }, modules: [mod('email-password')] });
    expect(has(titles, 'autofill')).toBe(false);
    expect(has(titles, 'reveals whether an account exists')).toBe(false);
    expect(has(titles, 'autocomplete')).toBe(false);
  });

  it('reports a P2 when the error differs for an unknown email', async () => {
    const { result } = await runFlows({ pages: { login: '/login-leaky' }, modules: [mod('email-password')] });
    const f = result.findings.find((x) => x.title.includes('login error reveals whether an account exists'));
    expect(f?.severity).toBe('P2');
  });

  it('checks remember me and logout without needing approval', async () => {
    const { titles, data } = await runFlows({ pages: { login: '/login' }, modules: [mod('remember-me'), mod('logout')] });
    expect(data.tested).toEqual(expect.arrayContaining(['remember-me', 'logout']));
    expect(data.skipped).toEqual([]);
    expect(titles.filter((t) => /remember me|logout/i.test(t))).toEqual([]);
  });
});

describe('auth-flows data-changing steps', () => {
  it('skips signup and reset without approval and changes nothing', async () => {
    const users = fixtureState.users.size;
    const mail = fixtureState.mail.length;
    const { data } = await runFlows({
      pages: { signup: '/signup-good', reset: '/reset', login: '/login' },
      modules: [mod('signup'), mod('reset-password')],
      mailpit: true,
    });
    expect(data.skipped).toContainEqual({ module: 'signup', reason: 'not approved: create' });
    expect(data.skipped).toContainEqual({ module: 'reset-password', reason: 'not approved: edit' });
    expect(fixtureState.users.size).toBe(users);
    expect(fixtureState.mail.length).toBe(mail);
  });

  it('signs up, resets through mock Mailpit and records the created user', async () => {
    const { ctx, text, result, data } = await runFlows({
      pages: { signup: '/signup-good', reset: '/reset', login: '/login' },
      modules: [mod('signup'), mod('reset-password')],
      mailpit: true,
      approve: { create: true, edit: true },
    });
    const email = `qa-test-${ctx.runId}@example.test`;
    expect(fixtureState.users.has(email)).toBe(true);
    expect(await readFile(join(ctx.runDir, 'created.jsonl'), 'utf8')).toContain(email);
    expect(result.findings.filter((f) => f.severity === 'P0' || f.severity === 'P1')).toEqual([]);
    expect([...fixtureState.resetTokens.values()].some((t) => t.email === email && t.used)).toBe(true);
    expect(data.skipped).toEqual([]);
    expect(data.tested).toEqual(expect.arrayContaining(['signup', 'reset-password']));
    expect(text).not.toContain(fixtureState.users.get(email)!); // generated password never reaches results
  });

  it('notes the reset flow as manual when no Mailpit URL is configured', async () => {
    const { data } = await runFlows({
      pages: { signup: '/signup-good', reset: '/reset' },
      modules: [mod('signup'), mod('reset-password')],
      approve: { create: true, edit: true },
    });
    expect(data.manual.join(' ')).toMatch(/reset-password/);
  });
});

describe('reset password judgement', () => {
  const approve = { create: true, edit: true };
  const flow = (reset: string) => runFlows({
    pages: { signup: '/signup-good', reset, login: '/login' }, modules: [mod('signup'), mod('reset-password')], mailpit: true, approve,
  });
  const serious = (r: ScanResult) => r.findings.filter((f) => f.severity === 'P0' || f.severity === 'P1');

  it('raises no P0 or P1 when the reset itself is rejected', async () => {
    const { result, data } = await flow('/reset-reject');
    expect(serious(result)).toEqual([]);
    expect(data.manual.some((m) => m.startsWith('reset could not be completed: ') && m.includes('unicorn'))).toBe(true);
  });

  it('raises a P0 when the old password keeps working after a successful reset', async () => {
    const { result } = await flow('/reset-keepold');
    expect(result.findings.find((f) => f.title.includes('old password still works'))).toMatchObject({ severity: 'P0', verified: true });
  });

  it('raises a P1 when the reset link can be reused', async () => {
    const { result } = await flow('/reset-reuse');
    expect(result.findings.find((f) => f.title.includes('link can be used a second time'))).toMatchObject({ severity: 'P1', verified: true });
    expect(result.findings.some((f) => f.severity === 'P0')).toBe(false);
  });
});

describe('private-page probes', () => {
  it('isLoggedIn is false for a client-side redirect and for a 401 without a session', async () => {
    const dir = await makeProject(minimalConfig({ baseUrl: server.url, auth: { pages: { login: '/login' }, modules: [] } }));
    const ctx = await createRun(dir);
    const browser = await launchBrowser();
    try {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(`${server.url}/login`);
      expect(await isLoggedIn(page, ctx, '/spa-private')).toBe(false);
      expect(await isLoggedIn(page, ctx, '/private-401')).toBe(false);
      await context.close();
    } finally {
      await browser.close();
    }
  });

  it.each(['/spa-private', '/private-401'])('does not raise the old-password P0 when the private page is %s', async (home) => {
    const { result } = await runFlows({
      pages: { signup: '/signup-good', reset: '/reset', login: '/login' }, modules: [mod('signup'), mod('reset-password')],
      mailpit: true, approve: { create: true, edit: true }, home,
    });
    expect(result.findings.some((f) => f.title.includes('old password still works'))).toBe(false);
  });
});

describe('unconfirmed accounts and safety', () => {
  const created = async (ctx: { runDir: string }) => (await readFile(join(ctx.runDir, 'created.jsonl'), 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l));

  it('records a submitted-but-unconfirmed signup for cleanup without claiming it in findings', async () => {
    const { ctx, result } = await runFlows({ pages: { signup: '/signup-lax' }, modules: [mod('signup')], approve: { create: true, edit: false } });
    const recs = await created(ctx);
    expect(recs).toContainEqual(expect.objectContaining({ kind: 'account (unconfirmed)', locator: `qa-test-${ctx.runId}@example.test` }));
    expect(recs).toContainEqual(expect.objectContaining({ kind: 'account (unconfirmed)', locator: `qa-test-${ctx.runId}-mismatch@example.test` }));
    const mismatch = result.findings.find((f) => f.title.includes('mismatched confirm password'));
    expect(mismatch?.verified).toBe(false);
    expect(mismatch?.actual).not.toMatch(/account exists/);
  });

  it('strips query strings and fragments from URLs in error notes', () => {
    const out = redactUrls('page.goto: net::ERR_X at http://127.0.0.1:1/reset/confirm?token=SECRET123&a=1 failed; see https://x.test/p#frag9');
    expect(out).not.toContain('SECRET123');
    expect(out).not.toContain('frag9');
    expect(out).toContain('http://127.0.0.1:1/reset/confirm?<redacted>');
    expect(redactUrls('plain message? yes')).toBe('plain message? yes');
    expect(redactUrls('goto http://app.test/reset/f3A9kQ2LmZ8xY7wV5tR1pN4 failed')).toBe('goto http://app.test/reset/<redacted> failed');
    expect(redactUrls('goto http://app.test/account/settings failed')).toBe('goto http://app.test/account/settings failed');
  });

  it('skips the error-message probe on production without security approval', async () => {
    const { data } = await runFlows({ pages: { login: '/login' }, modules: [mod('email-password')], environment: 'production' });
    expect(data.skipped).toContainEqual({ module: 'email-password', reason: 'not approved: security' });
  });
});

describe('robustness', () => {
  it('keeps other modules when one step throws', async () => {
    const { data, titles } = await runFlows({
      pages: { signup: '/signup-nobutton', login: '/login-keyonly' },
      modules: [mod('signup'), mod('email-password')],
      approve: { create: true, edit: false },
    });
    expect(data.manual.some((m) => m.startsWith('signup could not be checked: '))).toBe(true);
    expect(data.tested).toContain('email-password');
    expect(has(titles, 'login breaks with browser/password-manager autofill')).toBe(true);
  });

  it('says so when there is no remember me control', async () => {
    const { data } = await runFlows({ pages: { login: '/login-keyonly' }, modules: [mod('remember-me')] });
    expect(data.manual.join(' ')).toMatch(/no remember me control/);
  });
});

describe('signup that cannot be completed blindly', () => {
  const approve = { create: true, edit: false };

  it('fills extra required fields and completes', async () => {
    const { ctx, result } = await runFlows({ pages: { signup: '/signup-extra', login: '/login' }, modules: [mod('signup')], approve });
    expect(fixtureState.users.has(`qa-test-${ctx.runId}@example.test`)).toBe(true);
    expect(result.findings.filter((f) => f.title.includes('did not complete'))).toEqual([]);
  });

  it('stops at a CAPTCHA without submitting', async () => {
    const users = fixtureState.users.size;
    const { data, titles } = await runFlows({ pages: { signup: '/signup-captcha' }, modules: [mod('signup')], approve });
    expect(data.manual).toContain('signup has a CAPTCHA; complete it manually');
    expect(fixtureState.users.size).toBe(users);
    expect(has(titles, 'did not complete')).toBe(false);
  });

  it('reports an unverified P1 when every submission is rejected', async () => {
    const { result } = await runFlows({ pages: { signup: '/signup-reject' }, modules: [mod('signup')], approve });
    const f = result.findings.find((x) => x.title.includes('signup did not complete (unverified, needs a check)'));
    expect(f).toMatchObject({ severity: 'P1', verified: false });
    expect(f!.actual).toContain('Registration is closed');
  });
});

describe('module gating', () => {
  it('ignores modules that are absent or unconfirmed', async () => {
    const { result, data } = await runFlows({ pages: { login: '/otp-login' }, modules: [mod('otp', false)] });
    expect(result.findings).toEqual([]);
    expect(data.tested).toEqual([]);
    expect(JSON.stringify(data)).not.toContain('otp');
  });

  it('does not list confirmed modules it has no automated check for as tested', async () => {
    const { data } = await runFlows({ pages: { login: '/otp-login' }, modules: [mod('otp')] });
    expect(data.tested).not.toContain('otp');
  });
});
