import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { run as runReplay } from '../src/commands/replay.js';
import type { ScanResult } from '../src/lib/result.js';
import { createRun } from '../src/lib/run.js';
import { startFixtureServer } from './fixtures/server.js';
import { makeProject, minimalConfig } from './helpers.js';

let server: Awaited<ReturnType<typeof startFixtureServer>>;
beforeAll(async () => { server = await startFixtureServer(); });
afterAll(async () => { await server.close(); });

const CONFIG = `import { defineConfig } from '@playwright/test';
export default defineConfig({ testDir: '.', use: { baseURL: process.env.QA_BASE_URL }, workers: 1, retries: 0 });
`;
const SPEC = `import { test, expect } from '@playwright/test';
test('about page shows its heading', async ({ page }) => {
  await page.goto('/about');
  await expect(page.getByRole('heading', { name: 'About' })).toBeVisible();
});
test('about page promises a pricing link', async ({ page }) => {
  await page.goto('/about');
  await expect(page.getByRole('link', { name: 'Pricing' })).toBeVisible({ timeout: 1000 });
});
`;

async function replay(files: Record<string, string>) {
  const dir = await makeProject(minimalConfig({ baseUrl: server.url }), files);
  const ctx = await createRun(dir);
  await runReplay({ command: 'replay', project: dir, run: ctx.runId, flags: {}, positionals: [] });
  return JSON.parse(await readFile(join(ctx.runDir, 'results', 'replay.json'), 'utf8')) as ScanResult;
}

describe('replay', () => {
  it('is skipped when there are no saved tests', async () => {
    const res = await replay({});
    expect(res.status).toBe('skipped');
    expect(res.skippedReason).toBe('no saved tests');
  });

  it('skips @changes-data tests unless create, edit and delete are approved', async () => {
    const changing = `import { test, expect } from '@playwright/test';
test('creates an order @changes-data', async ({ page }) => {
  await page.goto('/about');
  await expect(page.getByRole('heading', { name: 'Nope' })).toBeVisible({ timeout: 500 });
});
`;
    const res = await replay({ '.qa/tests/web/playwright.config.ts': CONFIG, '.qa/tests/web/orders.spec.ts': changing, '.qa/tests/web/about.spec.ts': SPEC });
    expect(res.findings.map((f) => f.title).join()).not.toContain('creates an order');
    expect(res.findings).toHaveLength(1); // only the read-only failing test
    expect((res.data as { note?: string }).note).toMatch(/@changes-data tests skipped \(not approved: create\)/);
  }, 120_000);

  it('turns exactly the failing saved test into a REGRESSION finding', async () => {
    const res = await replay({ '.qa/tests/web/playwright.config.ts': CONFIG, '.qa/tests/web/about.spec.ts': SPEC });
    expect(res.status).toBe('ok');
    expect(res.findings).toHaveLength(1);
    expect(res.findings[0]).toMatchObject({ severity: 'P1', category: 'regression', verified: true, tags: ['REGRESSION'] });
    expect(res.findings[0].title).toContain('pricing link');
    expect(res.findings[0].actual).toMatch(/Pricing|toBeVisible/);
  }, 120_000);
});
