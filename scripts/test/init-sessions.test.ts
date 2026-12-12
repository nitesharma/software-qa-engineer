import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import { run as runInit } from '../src/commands/init.js';
import { ensureServer, stopServer } from '../src/lib/devserver.js';
import { launchBrowser, sessionFor, SessionError } from '../src/lib/browser.js';
import { createRun } from '../src/lib/run.js';
import { FIXTURE_PASSWORD } from './fixtures/server.js';
import { makeProject, minimalConfig, runFor } from './helpers.js';

const args = (project: string, flags: Record<string, string | boolean>) =>
  ({ command: 'init', project, flags, positionals: [] });

async function captureStdout(fn: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => { lines.push(a.join(' ')); };
  try { await fn(); } finally { console.log = orig; }
  return lines.join('\n');
}

describe('init', () => {
  it('creates scaffold, gitignore lines, detects dev command, and is idempotent', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'qa-init-'));
    await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { dev: 'next dev', start: 'next start' } }));
    await writeFile(join(dir, '.gitignore'), 'node_modules\n');
    const out = JSON.parse(await captureStdout(() => runInit(args(dir, { 'base-url': 'http://localhost:3000' }))));
    expect(out.devCommand).toBe('npm run dev');
    for (const f of ['.qa/config.json', '.qa/.env', '.qa/tests/web/playwright.config.ts']) {
      await expect(stat(join(dir, f))).resolves.toBeTruthy();
    }
    await expect(stat(join(dir, '.qa/personas'))).resolves.toBeTruthy();
    await expect(stat(join(dir, '.qa/scenarios'))).resolves.toBeTruthy();
    const cfg = JSON.parse(await readFile(join(dir, '.qa/config.json'), 'utf8'));
    expect(cfg.baseUrl).toBe('http://localhost:3000');
    expect(cfg.devCommand).toBe('npm run dev');
    expect(await readFile(join(dir, '.qa/tests/web/playwright.config.ts'), 'utf8')).toContain("testDir: '.'");
    expect(await readFile(join(dir, '.qa/tests/web/playwright.config.ts'), 'utf8')).toContain('process.env.QA_BASE_URL ??');
    expect((await stat(join(dir, '.qa/.env'))).mode & 0o077).toBe(0); // secrets file is owner-only

    await writeFile(join(dir, '.qa/config.json'), JSON.stringify({ ...cfg, marker: 1 }));
    await captureStdout(() => runInit(args(dir, { 'base-url': 'http://localhost:9999' })));
    const ignore = (await readFile(join(dir, '.gitignore'), 'utf8')).split('\n');
    expect(ignore.filter((l) => l === '.qa/runs/')).toHaveLength(1);
    expect(ignore.filter((l) => l === '.qa/.env')).toHaveLength(1);
    expect(ignore).toContain('node_modules');
    expect(JSON.parse(await readFile(join(dir, '.qa/config.json'), 'utf8')).marker).toBe(1);
  });

  it('falls back to start, then null', async () => {
    const a = await mkdtemp(join(tmpdir(), 'qa-init-'));
    await writeFile(join(a, 'package.json'), JSON.stringify({ scripts: { start: 'node .' } }));
    expect(JSON.parse(await captureStdout(() => runInit(args(a, { 'base-url': 'http://localhost:1' })))).devCommand).toBe('npm run start');
    const b = await mkdtemp(join(tmpdir(), 'qa-init-'));
    expect(JSON.parse(await captureStdout(() => runInit(args(b, { 'base-url': 'http://localhost:1' })))).devCommand).toBeNull();
  });
});

describe('ensureServer', () => {
  it('returns started:false when the local baseUrl already responds', async () => {
    const ctx = await createRun(await makeProject(minimalConfig()));
    expect(await ensureServer(ctx)).toEqual({ started: false });
  });
  it('refuses non-local baseUrls without any network probe', async () => {
    await expect(ensureServer(await runFor('https://shop.example.com'))).rejects.toThrow('refusing to start a server for a non-local baseUrl');
  });
});

describe('ensureServer spawn', () => {
  it('starts devCommand, then stopServer kills the whole process group', async () => {
    const port = 40000 + Math.floor(Math.random() * 20000);
    const cmd = `node -e "require('http').createServer((q,r)=>r.end('ok')).listen(${port},'127.0.0.1')"`;
    const ctx = await createRun(await makeProject(minimalConfig({ baseUrl: `http://127.0.0.1:${port}`, devCommand: cmd })));
    const r = await ensureServer(ctx);
    expect(r.started).toBe(true);
    expect((await fetch(ctx.config.baseUrl)).status).toBe(200);
    await stopServer(ctx);
    await new Promise((res) => setTimeout(res, 500));
    await expect(fetch(ctx.config.baseUrl)).rejects.toThrow();
  });
});

describe('sessionFor', () => {
  let browser: Browser;
  beforeAll(async () => { browser = await launchBrowser(); });
  afterAll(async () => { await browser.close(); });


  it('logs in via ui-form and reuses the cached storage state', async () => {
    const ctx = await createRun(await makeProject(minimalConfig({
      roles: [{ name: 'user', auth: 'ui-form', usernameEnv: 'U_EMAIL', passwordEnv: 'U_PASS' }],
      auth: { pages: { login: '/login' }, modules: [] },
    }), { '.qa/.env': `U_EMAIL=a@example.com\nU_PASS=${FIXTURE_PASSWORD}\n` }));
    const c1 = await sessionFor(ctx, browser, 'user');
    const page = await c1.newPage();
    const res = await page.goto(`${ctx.config.baseUrl}/dashboard`);
    expect(res?.status()).toBe(200);
    expect(page.url()).toContain('/dashboard');
    await c1.close();
    const file = join(ctx.runDir, 'sessions', 'user.json');
    const m1 = (await stat(file)).mtimeMs;
    const c2 = await sessionFor(ctx, browser, 'user', { width: 390, height: 844 });
    const p2 = await c2.newPage();
    await p2.goto(`${ctx.config.baseUrl}/dashboard`);
    expect(p2.url()).toContain('/dashboard');
    await c2.close();
    expect((await stat(file)).mtimeMs).toBe(m1);
  });

  it('re-logs in when the cached session was invalidated server-side', async () => {
    const ctx = await createRun(await makeProject(minimalConfig({
      roles: [{ name: 'user', auth: 'ui-form', usernameEnv: 'U_EMAIL', passwordEnv: 'U_PASS', home: '/dashboard' }],
      auth: { pages: { login: '/login' }, modules: [] },
    }), { '.qa/.env': `U_EMAIL=a@example.com\nU_PASS=${FIXTURE_PASSWORD}\n` }));
    await (await sessionFor(ctx, browser, 'user')).close();
    const file = join(ctx.runDir, 'sessions', 'user.json');
    const before = await readFile(file, 'utf8');
    await fetch(`${ctx.config.baseUrl}/__reset-sessions`, { method: 'POST' });
    const c = await sessionFor(ctx, browser, 'user');
    const page = await c.newPage();
    const res = await page.goto(`${ctx.config.baseUrl}/dashboard`);
    expect(res?.status()).toBe(200);
    expect(page.url()).toContain('/dashboard');
    expect(await readFile(file, 'utf8')).not.toBe(before);
    await c.close();
  });

  it('throws SessionError on a wrong password and never leaks it', async () => {
    const ctx = await createRun(await makeProject(minimalConfig({
      roles: [{ name: 'user', auth: 'ui-form', usernameEnv: 'U_EMAIL', passwordEnv: 'U_PASS' }],
      auth: { pages: { login: '/login' }, modules: [] },
    }), { '.qa/.env': 'U_EMAIL=a@example.com\nU_PASS=wrong-secret-xyz\n' }));
    const err = await sessionFor(ctx, browser, 'user').catch((e) => e);
    expect(err).toBeInstanceOf(SessionError);
    expect(String(err.message)).not.toContain('wrong-secret-xyz');
  });

  it('supabase-password sets the auth-token localStorage key', async () => {
    const url = inject('fixtureUrl');
    const ctx = await createRun(await makeProject(minimalConfig({
      roles: [{ name: 'sb', auth: 'supabase-password', usernameEnv: 'U_EMAIL', passwordEnv: 'U_PASS' }],
      supabase: { url, anonKeyEnv: 'ANON', publicTables: [] },
    }), { '.qa/.env': `U_EMAIL=a@example.com\nU_PASS=${FIXTURE_PASSWORD}\nANON=anon-test-key\n` }));
    const c = await sessionFor(ctx, browser, 'sb');
    const page = await c.newPage();
    await page.goto(ctx.config.baseUrl);
    const key = `sb-${new URL(url).hostname.split('.')[0]}-auth-token`;
    const stored = await page.evaluate((k) => localStorage.getItem(k), key);
    expect(JSON.parse(stored ?? 'null').access_token).toMatch(/^fixture-access/);
    await c.close();
  });

  it('supabase-password with a wrong password throws SessionError', async () => {
    const ctx = await createRun(await makeProject(minimalConfig({
      roles: [{ name: 'sb', auth: 'supabase-password', usernameEnv: 'U_EMAIL', passwordEnv: 'U_PASS' }],
      supabase: { url: inject('fixtureUrl'), anonKeyEnv: 'ANON', publicTables: [] },
    }), { '.qa/.env': 'U_EMAIL=a@example.com\nU_PASS=nope\nANON=k\n' }));
    await expect(sessionFor(ctx, browser, 'sb')).rejects.toBeInstanceOf(SessionError);
  });

  it('none gives an anonymous context; unknown role throws SessionError', async () => {
    const ctx = await createRun(await makeProject(minimalConfig({ roles: [{ name: 'anon', auth: 'none' }] })));
    const c = await sessionFor(ctx, browser, 'anon');
    await c.close();
    await expect(sessionFor(ctx, browser, 'ghost')).rejects.toBeInstanceOf(SessionError);
  });
});
