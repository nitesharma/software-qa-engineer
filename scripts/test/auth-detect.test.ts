import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { detectAuth, run as runAuthDetect, type AuthDetectData } from '../src/commands/auth-detect.js';
import { main } from '../src/cli.js';
import { createRun } from '../src/lib/run.js';
import { startFixtureServer } from './fixtures/server.js';
import { makeProject, minimalConfig } from './helpers.js';

let server: Awaited<ReturnType<typeof startFixtureServer>>;
beforeAll(async () => { server = await startFixtureServer(); });
afterAll(async () => { await server.close(); });

const names = (d: AuthDetectData) => d.modules.map((m) => m.name).sort();
const readConfig = async (dir: string) => JSON.parse(await readFile(join(dir, '.qa', 'config.json'), 'utf8'));

describe('auth-detect', () => {
  it('detects exactly the modules the fixture login page has, with evidence', async () => {
    const dir = await makeProject(minimalConfig({ baseUrl: server.url, auth: { pages: { login: '/login' }, modules: [] } }));
    const d = await detectAuth(await createRun(dir));
    expect(names(d)).toEqual(['email-password', 'remember-me', 'reset-password', 'signup', 'social']);
    for (const m of d.modules) {
      expect(m.confirmed).toBe(false);
      expect(m.evidence.length).toBeGreaterThan(0);
    }
    const reset = d.modules.find((m) => m.name === 'reset-password')!;
    expect(reset.evidence).toContain("/login: link 'Forgot password?'");
  });

  it('returns only otp for a password-less one-time-code page', async () => {
    const dir = await makeProject(minimalConfig({ baseUrl: server.url, auth: { pages: { login: '/otp-login' }, modules: [] } }));
    const d = await detectAuth(await createRun(dir));
    expect(names(d)).toEqual(['otp']);
  });

  it('reads package.json and supabase/config.toml from the project only', async () => {
    const dir = await makeProject(
      minimalConfig({ baseUrl: server.url, auth: { pages: { login: '/otp-login' }, modules: [] } }),
      {
        'package.json': JSON.stringify({ dependencies: { '@supabase/supabase-js': '^2' } }),
        'supabase/config.toml':
          '[auth.email]\nenable_signup = true\n\n[auth.external.google]\nenabled = true\n\n[auth.external.github]\nenabled = false\n',
      },
    );
    const d = await detectAuth(await createRun(dir));
    expect(names(d)).toEqual(['otp', 'signup', 'social']);
    const social = d.modules.find((m) => m.name === 'social')!;
    expect(social.evidence[0]).toBe('supabase/config.toml: [auth.external.google] enabled = true (code only, not seen in UI)');
    expect(social.evidence.join()).not.toContain('github');
    expect(d.modules.find((m) => m.name === 'signup')!.evidence[0]).toContain('supabase/config.toml: [auth.email] enable_signup = true');
  });

  it('warns instead of failing when a configured page is unreachable', async () => {
    const dir = await makeProject(
      minimalConfig({ baseUrl: server.url, auth: { pages: { login: '/login', reset: '/nope' }, modules: [] } }),
    );
    const d = await detectAuth(await createRun(dir));
    expect(d.warnings.join()).toContain('/nope');
    expect(names(d)).toContain('email-password');
  });

  it('writes results/auth-detect.json via the command', async () => {
    const dir = await makeProject(minimalConfig({ baseUrl: server.url, auth: { pages: { login: '/otp-login' }, modules: [] } }));
    const ctx = await createRun(dir);
    await runAuthDetect({ command: 'auth-detect', project: dir, run: ctx.runId, flags: {}, positionals: [] });
    const res = JSON.parse(await readFile(join(ctx.runDir, 'results', 'auth-detect.json'), 'utf8'));
    expect(res.status).toBe('ok');
    expect(res.data.modules.map((m: { name: string }) => m.name)).toEqual(['otp']);
  });

  const withPages = async (pages: Record<string, string>, files: Record<string, string> = {}) =>
    detectAuth(await createRun(await makeProject(minimalConfig({ baseUrl: server.url, auth: { pages, modules: [] } }), files)));

  it('ignores look-alike text, footer links and non-OTP code fields', async () => {
    const d = await withPages({ login: '/login-noisy' });
    expect(names(d)).toEqual([]);
    expect(d.warnings.join()).toContain('no auth signals found on login page /login-noisy');
  });

  it('finds a sign-up link in a login card footer but not in the site footer', async () => {
    const d = await withPages({ login: '/login-card' });
    expect(names(d)).toEqual(expect.arrayContaining(['email-password', 'signup']));
  });

  it('skips a page that redirects elsewhere and warns', async () => {
    const d = await withPages({ signup: '/signup-redirect' });
    expect(names(d)).not.toContain('signup');
    expect(d.modules.find((m) => m.name === 'signup')?.evidence.join() ?? '').not.toContain('sign-up form');
    expect(d.warnings).toContain('signup page redirected to /login');
  });

  it('waits for a hydrating SPA to render its form', async () => {
    const d = await withPages({ login: '/spa-login' });
    expect(names(d)).toEqual(['email-password']);
  });

  it('honours a global enable_signup = false and ignores array-of-tables headers', async () => {
    const d = await withPages({}, {
      'supabase/config.toml': '[auth]\nenable_signup = false\n\n[auth.email]\nenable_signup = true\n\n[auth.external.apple]\nenabled = false\n\n[[x]]\nenabled = true\n',
    });
    expect(names(d)).toEqual([]);
  });

  describe('--confirm', () => {
    it('exits 2 on an empty list', async () => {
      const dir = await makeProject(minimalConfig({ baseUrl: server.url }));
      expect(await main(['auth-detect', '--project', dir, '--confirm', ''])).toBe(2);
    });

    it('writes confirmed modules to config, keeping detected evidence and other fields', async () => {
      const dir = await makeProject(minimalConfig({ baseUrl: server.url, auth: { pages: { login: '/otp-login' }, mailpitUrl: 'http://m', modules: [] } }));
      const ctx = await createRun(dir);
      await runAuthDetect({ command: 'auth-detect', project: dir, run: ctx.runId, flags: {}, positionals: [] });
      await runAuthDetect({ command: 'auth-detect', project: dir, run: ctx.runId, flags: { confirm: 'otp' }, positionals: [] });
      const cfg = await readConfig(dir);
      expect(cfg.auth.modules).toEqual([{ name: 'otp', confirmed: true, evidence: expect.arrayContaining([expect.stringContaining('one-time-code')]) }]);
      expect(cfg.auth.mailpitUrl).toBe('http://m');
      expect(cfg.baseUrl).toBe(server.url);
    });

    it('allows a module without detected evidence, marked as confirmed by user', async () => {
      const dir = await makeProject(minimalConfig({ baseUrl: server.url }));
      await runAuthDetect({ command: 'auth-detect', project: dir, flags: { confirm: 'sso' }, positionals: [] });
      expect((await readConfig(dir)).auth.modules).toEqual([{ name: 'sso', confirmed: true, evidence: ['confirmed by user'] }]);
    });

    it('drops modules not in the list', async () => {
      const dir = await makeProject(minimalConfig({ baseUrl: server.url, auth: { pages: {}, modules: [{ name: 'signup', confirmed: true, evidence: ['x'] }] } }));
      await runAuthDetect({ command: 'auth-detect', project: dir, flags: { confirm: 'otp' }, positionals: [] });
      expect((await readConfig(dir)).auth.modules.map((m: { name: string }) => m.name)).toEqual(['otp']);
    });

    it('exits 2 on an unknown module name and leaves config untouched', async () => {
      const dir = await makeProject(minimalConfig({ baseUrl: server.url }));
      const before = await readFile(join(dir, '.qa', 'config.json'), 'utf8');
      const code = await main(['auth-detect', '--project', dir, '--confirm', 'otp,telepathy']);
      expect(code).toBe(2);
      expect(await readFile(join(dir, '.qa', 'config.json'), 'utf8')).toBe(before);
    });
  });
});
