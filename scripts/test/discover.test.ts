import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { discover, readDiscover, run as runDiscover, type DiscoverData } from '../src/commands/discover.js';
import { createRun } from '../src/lib/run.js';
import { FIXTURE_PASSWORD, fixtureHits, startFixtureServer } from './fixtures/server.js';
import { makeProject, minimalConfig } from './helpers.js';

// Own fixture server: /logout and other files' session resets would otherwise race with this crawl.
let server: Awaited<ReturnType<typeof startFixtureServer>>;
beforeAll(async () => { server = await startFixtureServer(); });
afterAll(async () => { await server.close(); });

const ENV = `QA_USER=u@example.com\nQA_PASS=${FIXTURE_PASSWORD}\n`;

async function ctxWith(extra: Record<string, unknown> = {}, baseUrl = server.url) {
  const dir = await makeProject(
    minimalConfig({
      baseUrl,
      auth: { pages: { login: '/login' }, modules: [] },
      roles: [
        { name: 'user', auth: 'ui-form', usernameEnv: 'QA_USER', passwordEnv: 'QA_PASS', home: '/dashboard' },
        { name: 'broken', auth: 'ui-form', usernameEnv: 'NOPE', passwordEnv: 'NOPE' },
      ],
      ...extra,
    }),
    { '.qa/.env': ENV },
  );
  return createRun(dir);
}

async function discoverAs(role: string, extra: Record<string, unknown> = {}) {
  const ctx = await ctxWith(extra);
  const data = await discover(ctx, [role]);
  return { ...data.byRole[role], warnings: data.warnings };
}

describe('discover', () => {
  it('does not follow logout or external links', async () => {
    const d = await discoverAs('user');
    expect(d.routes).not.toContain('/logout');
    expect(d.routes.some((r) => r.startsWith('http'))).toBe(false);
    expect(d.routes).toContain('/dashboard'); // session survived
  });

  it('dedupes query variants and honours maxPages', async () => {
    const d = await discoverAs('anonymous', { crawl: { maxPages: 15 } });
    expect(d.routes.filter((r) => r.startsWith('/products?')).length).toBe(1);
    expect(d.routes.length).toBeLessThanOrEqual(15);
  });

  it('stops at a small maxPages', async () => {
    const d = await discoverAs('anonymous', { crawl: { maxPages: 3 } });
    expect(d.routes.length).toBe(3);
  });

  it('records pushState routes but never clicks in-form or logout buttons', async () => {
    const { routes } = await discoverAs('anonymous');
    expect(routes).toContain('/spa/settings');
    expect(routes).not.toContain('/spa/in-form');
    expect(routes).not.toContain('/spa/signed-out');
  });

  it('captures forms with field metadata', async () => {
    const f = (await discoverAs('anonymous')).forms.find((f) => f.route === '/contact')!;
    expect(f.inForm).toBe(true);
    expect(f.method).toBe('POST');
    expect(f.fields.find((x) => x.name === 'email')).toMatchObject({ type: 'email', required: true, label: 'Email', autocomplete: 'email' });
    expect(f.fields.find((x) => x.name === 'message')).toMatchObject({ type: 'textarea', required: false });
  });

  it('records same-origin XHR/fetch calls', async () => {
    const { api } = await discoverAs('anonymous');
    expect(api.find((a) => a.url.startsWith('/api/ping'))).toMatchObject({ method: 'GET', status: 200 });
  });

  it('never fires mutations or navigates to excluded URLs from neutral buttons', async () => {
    const ctx = await ctxWith();
    const data = await discover(ctx, ['user']);
    expect(data.byRole.user.routes).toContain('/danger');
    expect(data.byRole.user.routes).toContain('/dashboard'); // /danger's "Account" button did not log the role out
    expect(data.byRole.user.routes).not.toContain('/logout');
    expect(fixtureHits.thing).toBe(0);
    expect(data.byRole.user.api).toContainEqual({ method: 'DELETE', url: '/api/thing', status: 0, ms: 0, bytes: 0, blocked: true });
  });

  it('survives pages that redirect client-side mid-crawl', async () => {
    const { routes } = await discoverAs('anonymous');
    expect(routes).toContain('/contact');
    expect(routes).toContain('/stream');
  });

  it('does not hang on never-ending responses', async () => {
    const { api } = await discoverAs('anonymous');
    expect(api.find((a) => a.url === '/api/hang')).toMatchObject({ status: 200, bytes: -1 });
  });

  it('warns when few routes found', async () => {
    const ctx = await ctxWith({}, `${server.url}/single`);
    const r = await discover(ctx, ['anonymous']);
    expect(r.warnings).toContain('few routes found for anonymous');
  });

  it('warns on a failed session and continues with other roles', async () => {
    const ctx = await ctxWith();
    const r = await discover(ctx, ['broken', 'anonymous']);
    expect(r.warnings.some((w) => w.startsWith('session failed for broken: '))).toBe(true);
    expect(r.byRole.anonymous.routes.length).toBeGreaterThan(3);
    expect(r.byRole.broken).toBeUndefined();
  });

  it('run() writes results/discover.json readable via readDiscover', async () => {
    const ctx = await ctxWith();
    await runDiscover({ command: 'discover', project: ctx.projectDir, run: ctx.runId, flags: { roles: 'anonymous' }, positionals: [] });
    const saved = JSON.parse(await readFile(join(ctx.runDir, 'results', 'discover.json'), 'utf8'));
    expect(saved.status).toBe('ok');
    const d = (await readDiscover(ctx.runDir)) as DiscoverData;
    expect(Object.keys(d.byRole)).toEqual(['anonymous']);
    expect(await readDiscover(join(ctx.runDir, 'missing'))).toBeNull();
  });
});
