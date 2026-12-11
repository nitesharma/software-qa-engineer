import { spawnSync } from 'node:child_process';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, inject, test } from 'vitest';
import { classifyEnvironment, loadConfig, loadSecrets, parseConfig } from '../src/lib/config.js';
import { createRun, openRun } from '../src/lib/run.js';
import { readResults, runScan } from '../src/lib/result.js';
import { makeProject, minimalConfig } from './helpers.js';

test('classifyEnvironment', () => {
  const c = (baseUrl: string, extra = {}) => classifyEnvironment(parseConfig({ baseUrl, roles: [], auth: { pages: {}, modules: [] }, ...extra }));
  expect(c('http://localhost:3000')).toBe('local');
  expect(c('http://127.0.0.1:5173')).toBe('local');
  expect(c('http://[::1]:3000')).toBe('local');
  expect(c('http://app.localhost:3000')).toBe('local');
  expect(c('http://shop.test')).toBe('local');
  expect(c('https://app.example.com', { stagingHosts: ['app.example.com'] })).toBe('staging');
  expect(c('https://staging.example.com')).toBe('production'); // not listed -> safe default
  expect(c('https://x.example.com', { environment: 'staging' })).toBe('staging');
  expect(c('http://localhost:3000', { environment: 'production' })).toBe('production'); // explicit wins
});

test('parseConfig applies defaults', () => {
  const cfg = parseConfig({ baseUrl: 'http://localhost:3000', roles: [], auth: { pages: {}, modules: [] } });
  expect(cfg.stagingHosts).toEqual([]);
  expect(cfg.viewports.map((v) => v.name)).toEqual(['mobile', 'desktop']);
  expect(cfg.crawl.maxPages).toBe(50);
  expect(cfg.crawl.exclude).toContain('/logout');
  expect(cfg.access).toEqual([]);
  expect(cfg.forms.skip).toEqual([]);
});

test('loadConfig reports the bad field', async () => {
  const dir = await makeProject({ baseUrl: 'not a url' });
  await expect(loadConfig(dir)).rejects.toThrow(/baseUrl/);
});

test('loadConfig reads a valid config', async () => {
  const dir = await makeProject(minimalConfig());
  expect((await loadConfig(dir)).baseUrl).toBe(inject('fixtureUrl'));
});

test('createRun makes dirs and openRun reopens it', async () => {
  const dir = await makeProject(minimalConfig());
  const ctx = await createRun(dir);
  expect(ctx.runId).toMatch(/^\d{8}-\d{6}-[0-9a-f]{4}$/);
  expect(ctx.env).toBe('local');
  await access(join(ctx.runDir, 'results'));
  await access(join(ctx.runDir, 'evidence'));
  const again = await openRun(dir, ctx.runId);
  expect(again.runDir).toBe(ctx.runDir);
  await expect(openRun(dir, '19990101-000000-abcd')).rejects.toThrow();
});

test('runScan writes result and converts throw to error', async () => {
  const ctx = await createRun(await makeProject(minimalConfig()));
  const r = await runScan('boom', ctx, async () => { throw new Error('x'); });
  expect(r.status).toBe('error');
  expect(r.error).toBe('x');
  expect((await readResults(ctx.runDir)).map((x) => x.scan)).toEqual(['boom']);
});

test('runScan returns ok with findings and data, and skipped with a reason', async () => {
  const ctx = await createRun(await makeProject(minimalConfig()));
  const ok = await runScan('fine', ctx, async () => ({ findings: [], data: { n: 1 } }));
  expect(ok.status).toBe('ok');
  expect(ok.data).toEqual({ n: 1 });
  const sk = await runScan('nope', ctx, async () => ({ findings: [], skippedReason: 'no auth pages' }));
  expect(sk.status).toBe('skipped');
  expect(sk.skippedReason).toBe('no auth pages');
  expect((await readResults(ctx.runDir)).map((x) => x.scan).sort()).toEqual(['fine', 'nope']);
});

test('loadSecrets parses .qa/.env', async () => {
  const dir = await makeProject(minimalConfig(), { '.qa/.env': '# c\nADMIN_PASSWORD=s3cret\n' });
  expect(await loadSecrets(dir)).toEqual({ ADMIN_PASSWORD: 's3cret' });
});

test('loadSecrets returns {} when the file is missing', async () => {
  expect(await loadSecrets(await makeProject(minimalConfig()))).toEqual({});
});

test('fixture server serves GET /', async () => {
  const res = await fetch(inject('fixtureUrl') + '/');
  expect(res.status).toBe(200);
  expect(await res.text()).toContain('<html');
});

test('CLI: new-run prints runId; unknown command exits 2 with command list', async () => {
  const dir = await makeProject(minimalConfig());
  const cli = join(import.meta.dirname, '../src/cli.ts');
  const ok = spawnSync('npx', ['tsx', cli, 'new-run', '--project', dir], { encoding: 'utf8' });
  expect(ok.status).toBe(0);
  expect(JSON.parse(ok.stdout).runId).toMatch(/^\d{8}-\d{6}-[0-9a-f]{4}$/);
  const bad = spawnSync('npx', ['tsx', cli, 'bogus', '--project', dir], { encoding: 'utf8' });
  expect(bad.status).toBe(2);
  expect(bad.stderr + bad.stdout).toContain('new-run');
});
