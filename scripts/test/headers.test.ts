import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { run as runHeaders } from '../src/commands/headers.js';
import { writeResult, type ScanResult } from '../src/lib/result.js';
import { createRun } from '../src/lib/run.js';
import { FIXTURE_COOKIE_VALUE, startFixtureServer } from './fixtures/server.js';
import { makeProject, minimalConfig } from './helpers.js';

let plain: Awaited<ReturnType<typeof startFixtureServer>>;
let secure: Awaited<ReturnType<typeof startFixtureServer>>;
beforeAll(async () => {
  plain = await startFixtureServer();
  secure = await startFixtureServer({ secureHeaders: true });
});
afterAll(async () => { await plain.close(); await secure.close(); });

async function scan(baseUrl: string, fromDiscover = false) {
  const dir = await makeProject(minimalConfig({ baseUrl }));
  const ctx = await createRun(dir);
  if (fromDiscover) {
    // discover records same-origin API calls as relative paths
    await writeResult(ctx.runDir, { scan: 'discover', status: 'ok', startedAt: '', finishedAt: '', findings: [],
      data: { byRole: { anonymous: { routes: ['/'], forms: [], api: [{ method: 'GET', url: '/api/data', status: 200, ms: 1, bytes: 12 }] } }, warnings: [] } });
  }
  await runHeaders({ command: 'headers', project: dir, run: ctx.runId, flags: fromDiscover ? {} : { routes: '/,/api/data' }, positionals: [] });
  const res = JSON.parse(await readFile(join(ctx.runDir, 'results', 'headers.json'), 'utf8')) as ScanResult;
  return { ctx, res };
}
const titles = (r: ScanResult) => r.findings.map((f) => f.title).join('\n');

describe('headers', () => {
  it('reports missing headers, the cookie flags and the CORS reflection on the default fixture', async () => {
    const { res } = await scan(plain.url);
    expect(res.status).toBe('ok');
    const t = titles(res);
    expect(t).toMatch(/Content-Security-Policy/);
    expect(t).toMatch(/nosniff/);
    expect(t).toMatch(/frame-ancestors/);
    expect(t).toMatch(/Referrer-Policy/);
    expect(t).not.toMatch(/Strict-Transport-Security/); // http only
    expect(t).not.toMatch(/without Secure/);
    const httpOnly = res.findings.find((f) => /HttpOnly/.test(f.title));
    expect(httpOnly).toMatchObject({ severity: 'P1', category: 'security', verified: true });
    expect(res.findings.find((f) => /SameSite/.test(f.title))?.severity).toBe('P2');
    const cors = res.findings.find((f) => /CORS/.test(f.title));
    expect(cors).toMatchObject({ severity: 'P0', category: 'security', route: '/api/data' });
    expect(cors?.evidence.requests?.[0]).toMatchObject({ method: 'GET', status: 200 });
    expect(res.findings.find((f) => /Content-Security-Policy/.test(f.title))?.severity).toBe('P2');
  });

  it('reports nothing for a server that sends the recommended headers', async () => {
    const { res } = await scan(secure.url);
    expect(res.status).toBe('ok');
    expect(res.findings).toEqual([]);
  });

  it('never writes a cookie value into any result file', async () => {
    const { ctx } = await scan(plain.url);
    for (const n of await readdir(join(ctx.runDir, 'results'))) {
      expect(await readFile(join(ctx.runDir, 'results', n), 'utf8')).not.toContain(FIXTURE_COOKIE_VALUE);
    }
  });

  it('reads routes and relative API paths from discover', async () => {
    const { res } = await scan(plain.url, true);
    expect(res.status).toBe('ok');
    expect(res.findings.some((f) => /CORS/.test(f.title) && f.route === '/api/data')).toBe(true);
  });
});
