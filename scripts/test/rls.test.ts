import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { run as runRls } from '../src/commands/rls.js';
import type { ScanResult } from '../src/lib/result.js';
import { createRun } from '../src/lib/run.js';
import { FIXTURE_PASSWORD, startFixtureServer } from './fixtures/server.js';
import { makeProject, minimalConfig } from './helpers.js';

let server: Awaited<ReturnType<typeof startFixtureServer>>;
beforeAll(async () => { server = await startFixtureServer(); });
afterAll(async () => { await server.close(); });

const ANON = 'anon-key-do-not-leak-55aa';

async function scan(withSupabase = true) {
  const config = minimalConfig({
    baseUrl: server.url,
    ...(withSupabase ? {
      supabase: { url: server.url, anonKeyEnv: 'SB_ANON', publicTables: ['products'] },
      roles: [
        { name: 'alice', auth: 'supabase-password', usernameEnv: 'A_USER', passwordEnv: 'A_PASS' },
        { name: 'bob', auth: 'supabase-password', usernameEnv: 'B_USER', passwordEnv: 'B_PASS' },
      ],
    } : {}),
  });
  const env = `SB_ANON=${ANON}\nA_USER=a@example.test\nA_PASS=${FIXTURE_PASSWORD}\nB_USER=b@example.test\nB_PASS=${FIXTURE_PASSWORD}\n`;
  const dir = await makeProject(config, { '.qa/.env': env });
  const ctx = await createRun(dir);
  await runRls({ command: 'rls', project: dir, run: ctx.runId, flags: {}, positionals: [] });
  const text = await readFile(join(ctx.runDir, 'results', 'rls.json'), 'utf8');
  return { res: JSON.parse(text) as ScanResult, text };
}

describe('rls', () => {
  it('flags anonymous orders (P0) and identical A/B orders (unverified P1), nothing else', async () => {
    const { res } = await scan();
    expect(res.status).toBe('ok');
    const anon = res.findings.filter((f) => f.severity === 'P0');
    expect(anon).toHaveLength(1);
    expect(anon[0]).toMatchObject({ category: 'security', verified: true });
    expect(anon[0].tags).toContain('table:orders');
    const ab = res.findings.filter((f) => f.severity === 'P1');
    expect(ab).toHaveLength(1);
    expect(ab[0]).toMatchObject({ verified: false, suggestedFix: 'check RLS policy uses auth.uid()' });
    expect(ab[0].title).toMatch(/possible missing per-user RLS/);
    expect(res.findings.some((f) => f.tags.includes('table:products') || f.tags.includes('table:profiles'))).toBe(false);
    const tables = (res.data as { tables: { table: string; identicalAB: boolean; aRows: number }[] }).tables;
    expect(tables.find((t) => t.table === 'profiles')).toMatchObject({ identicalAB: false, aRows: 1 });
  });

  it('is skipped without a supabase config', async () => {
    const { res } = await scan(false);
    expect(res.status).toBe('skipped');
    expect(res.skippedReason).toBe('no supabase config');
  });

  it('never writes the anon key into the result', async () => {
    const { text } = await scan();
    expect(text).not.toContain(ANON);
  });
});
