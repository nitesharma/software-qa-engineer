import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { run as runPerf } from '../src/commands/perf.js';
import { run as runStack } from '../src/commands/stack.js';
import type { ScanResult } from '../src/lib/result.js';
import { createRun } from '../src/lib/run.js';
import { startFixtureServer } from './fixtures/server.js';
import { makeProject, minimalConfig } from './helpers.js';

let server: Awaited<ReturnType<typeof startFixtureServer>>;
beforeAll(async () => { server = await startFixtureServer(); });
afterAll(async () => { await server.close(); });

async function result(dir: string, runId: string, name: string) {
  return JSON.parse(await readFile(join(dir, '.qa', 'runs', runId, 'results', `${name}.json`), 'utf8')) as ScanResult;
}

describe('perf', () => {
  it('reports the slow API (P2) and the large script (P3) on /heavy, and gets Lighthouse scores', async () => {
    const dir = await makeProject(minimalConfig({ baseUrl: server.url }));
    const ctx = await createRun(dir);
    await runPerf({ command: 'perf', project: dir, run: ctx.runId, flags: { routes: '/heavy' }, positionals: [] });
    const res = await result(dir, ctx.runId, 'perf');
    expect(res.status).toBe('ok');
    const slow = res.findings.filter((f) => f.tags.includes('slow-request'));
    expect(slow).toHaveLength(1);
    expect(slow[0]).toMatchObject({ severity: 'P2', category: 'performance' });
    expect(slow[0].title).toContain('/slow-api');
    const big = res.findings.filter((f) => f.tags.includes('large-response'));
    expect(big).toHaveLength(1);
    expect(big[0]).toMatchObject({ severity: 'P3' });
    expect(big[0].title).toContain('/big.js');
    const lh = (res.data as { lighthouse: Record<string, { performance: number | null }> | null }).lighthouse;
    expect(lh).not.toBeNull();
    expect(typeof lh!['/heavy'].performance).toBe('number');
  }, 180_000);
});

describe('stack', () => {
  it('skips a Shopify theme when the shopify CLI is not on PATH', async () => {
    const dir = await makeProject(minimalConfig({ baseUrl: server.url }), { 'layout/theme.liquid': '{{ content_for_layout }}', 'next.config.mjs': 'export default {}' });
    const ctx = await createRun(dir);
    const path = process.env.PATH;
    process.env.PATH = '/nonexistent-bin';
    try {
      await runStack({ command: 'stack', project: dir, run: ctx.runId, flags: {}, positionals: [] });
    } finally {
      process.env.PATH = path;
    }
    const res = await result(dir, ctx.runId, 'stack');
    expect(res.status).toBe('skipped');
    expect(res.skippedReason).toBe('shopify CLI not installed');
    expect(res.data).toMatchObject({ framework: 'nextjs', shopifyTheme: true });
  });
});
