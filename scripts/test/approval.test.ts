import { appendFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { can, listCreated, markDeleted, readApproval, recordCreated, testLabel, writeApproval } from '../src/lib/approval.js';
import { openRun } from '../src/lib/run.js';
import { localRun, makeProject, minimalConfig, runFor } from './helpers.js';

afterEach(() => vi.restoreAllMocks());

const cli = join(import.meta.dirname, '../src/cli.ts');
const sh = (...a: string[]) => spawnSync('npx', ['tsx', cli, ...a], { encoding: 'utf8' });

test('nothing allowed without approval file', async () => {
  const ctx = await localRun();
  expect(can(ctx, await readApproval(ctx.runDir), 'create')).toEqual({ ok: false, reason: 'not approved: create' });
});

test('local: approved category allowed, others not', async () => {
  const ctx = await localRun();
  const a = { create: true, edit: false, delete: false, fuzz: false, security: false };
  expect(can(ctx, a, 'create').ok).toBe(true);
  expect(can(ctx, a, 'delete').ok).toBe(false);
});

test('production needs matching productionHost', async () => {
  const ctx = await runFor('https://shop.example.com');
  const a = { create: true, edit: true, delete: true, fuzz: true, security: true };
  expect(can(ctx, a, 'create')).toEqual({ ok: false, reason: 'production not confirmed for shop.example.com' });
  expect(can(ctx, { ...a, productionHost: 'other.example.com' }, 'create').ok).toBe(false);
  expect(can(ctx, { ...a, productionHost: 'shop.example.com' }, 'create').ok).toBe(true);
});

test('write/read approval round-trips', async () => {
  const ctx = await localRun();
  const a = { create: true, edit: false, delete: false, fuzz: false, security: true, approvedAt: 'x' };
  await writeApproval(ctx.runDir, a);
  expect(await readApproval(ctx.runDir)).toEqual(a);
});

test('created items are listed and can be marked deleted', async () => {
  const ctx = await localRun();
  await recordCreated(ctx, { kind: 'order', label: testLabel(ctx.runId), locator: '/orders/9', via: 'ui' });
  await recordCreated(ctx, { kind: 'order', label: testLabel(ctx.runId), locator: '/orders/10', via: 'api' });
  await markDeleted(ctx.runDir, '/orders/9');
  expect(await listCreated(ctx.runDir)).toMatchObject([
    { locator: '/orders/9', deleted: true },
    { locator: '/orders/10', deleted: false },
  ]);
  expect(testLabel('20261211-101500-ab12')).toBe('qa-test-20261211-101500-ab12');
});

test('listCreated is empty when nothing was recorded', async () => {
  expect(await listCreated((await localRun()).runDir)).toEqual([]);
});

test('CLI approve writes only passed categories; cleanup lists and marks deleted', async () => {
  const dir = await makeProject(minimalConfig());
  const runId = JSON.parse(sh('new-run', '--project', dir).stdout).runId;
  const ap = sh('approve', '--project', dir, '--run', runId, '--create', '--production-host', 'h.example.com');
  expect(ap.status).toBe(0);
  const summary = JSON.parse(ap.stdout);
  expect(summary).toMatchObject({ create: true, edit: false, delete: false, fuzz: false, security: false, productionHost: 'h.example.com' });
  expect(new Date(summary.approvedAt).toISOString()).toBe(summary.approvedAt);
  const ctx = await openRun(dir, runId);
  expect((await readApproval(ctx.runDir)).create).toBe(true);
  await recordCreated(ctx, { kind: 'u', label: testLabel(runId), locator: '/u/1', via: 'ui' });
  expect(JSON.parse(sh('cleanup', '--project', dir, '--run', runId).stdout)).toMatchObject([{ locator: '/u/1', deleted: false }]);
  expect(sh('cleanup', '--project', dir, '--run', runId, '--mark-deleted', '/u/1').status).toBe(0);
  expect((await listCreated(ctx.runDir))[0].deleted).toBe(true);
});

test('CLI: --project / --run without a value exits 2', async () => {
  const dir = await makeProject(minimalConfig());
  const a = sh('approve', '--project');
  expect(a.status).toBe(2);
  expect(a.stderr).toContain('--project');
  const b = sh('approve', '--project', dir, '--run');
  expect(b.status).toBe(2);
  expect(b.stderr).toContain('--run');
});

test('openRun rejects malformed run ids before touching the filesystem', async () => {
  const dir = await makeProject(minimalConfig());
  await expect(openRun(dir, '../x')).rejects.toThrow(/Invalid run id/);
});

test('readApproval fails closed on a corrupt approval.json, naming the file', async () => {
  const ctx = await localRun();
  await writeFile(join(ctx.runDir, 'approval.json'), '{"create": tru');
  await expect(readApproval(ctx.runDir)).rejects.toThrow(/Corrupt approval file.*approval\.json/);
  await writeFile(join(ctx.runDir, 'approval.json'), '[]');
  await expect(readApproval(ctx.runDir)).rejects.toThrow(/Corrupt approval file/);
});

test('listCreated skips and warns on a truncated line, keeping good items', async () => {
  const ctx = await localRun();
  await recordCreated(ctx, { kind: 'o', label: 'l', locator: '/a', via: 'ui' });
  await appendFile(join(ctx.runDir, 'created.jsonl'), '{"kind":"o","lab\n');
  await recordCreated(ctx, { kind: 'o', label: 'l', locator: '/b', via: 'ui' });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const items = await listCreated(ctx.runDir);
  expect(items.map((i) => i.locator)).toEqual(['/a', '/b']);
  expect(warn).toHaveBeenCalledTimes(1);
});

test('append after a partial last line with no trailing newline is not lost', async () => {
  const ctx = await localRun();
  await recordCreated(ctx, { kind: 'o', label: 'l', locator: '/a', via: 'ui' });
  await appendFile(join(ctx.runDir, 'created.jsonl'), '{"kind":"o","lab');
  await recordCreated(ctx, { kind: 'o', label: 'l', locator: '/b', via: 'ui' });
  await markDeleted(ctx.runDir, '/b');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect(await listCreated(ctx.runDir)).toMatchObject([{ locator: '/a', deleted: false }, { locator: '/b', deleted: true }]);
});
