import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type Route = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;

export function html(body: string, status = 200): Route {
  return (_req, res) => {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body);
  };
}

/** Route table keyed by "METHOD /path". Later tasks add entries here (deliberate bugs, mock Mailpit, mock Supabase). */
export const routes: Record<string, Route> = {
  'GET /': html('<!doctype html><html lang="en"><head><title>Fixture</title></head><body><main><h1>Fixture app</h1></main></body></html>'),
};

routes['GET /low-contrast'] = html(
  '<!doctype html><html lang="en"><head><title>Low contrast</title></head><body style="background:#fff"><main><p style="color:#cbd5e1">Pale text on white</p></main></body></html>',
);

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

const loginPage = (error = '') =>
  `<!doctype html><html lang="en"><head><title>Login</title></head><body><main><h1>Log in</h1>${error ? `<p role="alert">${error}</p>` : ''}` +
  `<form method="post" action="/login"><label for="e">Email</label><input id="e" name="email" type="text">` +
  `<label for="p">Password</label><input id="p" name="password" type="password"><button type="submit">Log in</button></form></main></body></html>`;

/** Test credentials accepted by the fixture login and mock Supabase token endpoint. */
export const FIXTURE_PASSWORD = 'fixture-pass';

/** Server-side session store; POST /__reset-sessions invalidates every issued sid. */
const sessions = new Set<string>();
routes['POST /__reset-sessions'] = (_req, res) => { sessions.clear(); res.writeHead(204); res.end(); };

routes['GET /login'] = html(loginPage());
routes['POST /login'] = async (req, res) => {
  const form = new URLSearchParams(await readBody(req));
  if (form.get('password') === FIXTURE_PASSWORD && form.get('email')) {
    const sid = `s${Math.random().toString(36).slice(2)}`;
    sessions.add(sid);
    res.writeHead(303, { location: '/dashboard', 'set-cookie': `sid=${sid}; Path=/; HttpOnly` });
    res.end();
    return;
  }
  html(loginPage('Invalid credentials'), 401)(req, res);
};
routes['GET /dashboard'] = (req, res) => {
  const sid = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
  if (!sid || !sessions.has(sid)) {
    res.writeHead(302, { location: '/login' });
    res.end();
    return;
  }
  html('<!doctype html><html lang="en"><head><title>Dashboard</title></head><body><main><h1>Dashboard</h1></main></body></html>')(req, res);
};
routes['POST /auth/v1/token'] = async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://fixture');
  const body = JSON.parse((await readBody(req)) || '{}') as { email?: string; password?: string };
  const ok = url.searchParams.get('grant_type') === 'password' && req.headers.apikey && body.password === FIXTURE_PASSWORD;
  res.writeHead(ok ? 200 : 400, { 'content-type': 'application/json' });
  res.end(JSON.stringify(ok
    ? { access_token: 'fixture-access', refresh_token: 'fixture-refresh', token_type: 'bearer', expires_in: 3600, user: { id: 'u1', email: body.email } }
    : { error: 'invalid_grant', error_description: 'Invalid login credentials' }));
};

export async function startFixtureServer(): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer(async (req, res) => {
    const path = new URL(req.url ?? '/', 'http://fixture').pathname;
    const route = routes[`${req.method} ${path}`];
    if (!route) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    try {
      await route(req, res);
    } catch {
      res.writeHead(500);
      res.end('fixture error');
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}
