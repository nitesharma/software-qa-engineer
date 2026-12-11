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
  'GET /': html(
    '<!doctype html><html lang="en"><head><title>Fixture</title></head><body><main><h1>Fixture app</h1><nav>' +
    '<a href="/danger">Danger</a> <a href="/flaky">Flaky</a> <a href="/stream">Stream</a> <a href="/about">About</a> <a href="/products-list">Products</a> <a href="/logout">Log out</a> ' +
    '<a href="/external">External</a> <a href="/spa">SPA</a> <a href="/contact">Contact</a> <a href="/dashboard">Dashboard</a>' +
    '</nav></main><script>fetch("/api/ping")</script></body></html>',
  ),
};

const page = (title: string, body: string) =>
  html(`<!doctype html><html lang="en"><head><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`);

/** Counts requests that reached mutation endpoints (discover must never cause any). */
export const fixtureHits = { thing: 0 };
routes['DELETE /api/thing'] = (_req, res) => { fixtureHits.thing++; res.writeHead(204); res.end(); };
routes['GET /danger'] = page(
  'Danger',
  '<button id="a">Account</button><button id="b">Sync</button>' +
    '<script>document.getElementById("a").onclick=()=>{location.href="/logout"};' +
    'document.getElementById("b").onclick=()=>{fetch("/api/thing",{method:"DELETE"})};</script>',
);
routes['GET /flaky'] = page('Flaky', '<button>Noop</button><script>setTimeout(()=>location.replace("/about"),30)</script>');
routes['GET /stream'] = page('Stream', '<script>fetch("/api/hang")</script>');
routes['GET /api/hang'] = (_req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.write('start'); };
routes['GET /about'] = page('About', '<p>About us.</p>');
routes['GET /api/ping'] = (_req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); };
routes['GET /products-list'] = page(
  'Products',
  Array.from({ length: 200 }, (_, i) => `<a href="/products?id=${i + 1}">Product ${i + 1}</a>`).join(' '),
);
routes['GET /products'] = page('Product', '<p>A product.</p>');
routes['GET /external'] = page('External', '<a href="https://example.org/">Elsewhere</a>');
routes['GET /single'] = page('Single', '<p>No links here.</p>');
routes['GET /spa'] = page(
  'SPA',
  '<button id="go">Settings</button><button id="out">Log out</button>' +
    '<form><button type="button" id="in-form">Hidden route</button></form>' +
    '<script>document.getElementById("go").onclick=()=>history.pushState({}, "", "/spa/settings");' +
    'document.getElementById("in-form").onclick=()=>history.pushState({}, "", "/spa/in-form");' +
    'document.getElementById("out").onclick=()=>history.pushState({}, "", "/spa/signed-out");</script>',
);
routes['GET /spa/settings'] = routes['GET /spa'];
routes['GET /contact'] = page(
  'Contact',
  '<form id="contact" method="post" action="/contact"><label for="n">Name</label><input id="n" name="name" type="text">' +
    '<label for="em">Email</label><input id="em" name="email" type="email" required autocomplete="email">' +
    '<label for="m">Message</label><textarea id="m" name="message"></textarea><button type="submit">Send</button></form>',
);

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
  `<label for="p">Password</label><input id="p" name="password" type="password">` +
  `<label for="rm"><input id="rm" name="remember" type="checkbox"> Remember me</label><button type="submit">Log in</button></form>` +
  `<p><a href="/reset">Forgot password?</a> <a href="/signup-bad">Sign up</a></p>` +
  `<button type="button">Continue with Google</button></main></body></html>`;

/** Test credentials accepted by the fixture login and mock Supabase token endpoint. */
export const FIXTURE_PASSWORD = 'fixture-pass';

/** Server-side session store; POST /__reset-sessions invalidates every issued sid. */
const sessions = new Set<string>();
routes['POST /__reset-sessions'] = (_req, res) => { sessions.clear(); res.writeHead(204); res.end(); };

routes['GET /login'] = html(loginPage());
/** Minimal pages for auth-detect; Task 7 fleshes these out. */
routes['GET /signup-bad'] = page(
  'Sign up',
  '<form method="post" action="/signup-bad"><label for="se">Email</label><input id="se" name="email" type="text">' +
    '<label for="sp">Password</label><input id="sp" name="password" type="password"><button type="submit">Create account</button></form>',
);
routes['GET /reset'] = page(
  'Reset password',
  '<form method="post" action="/reset"><label for="re">Email</label><input id="re" name="email" type="text"><button type="submit">Send reset link</button></form>',
);
/** Pages with look-alike text that must not produce signals. */
routes['GET /login-noisy'] = html(
  '<!doctype html><html lang="en"><head><title>Noisy</title></head><body><main><h1>Welcome</h1>' +
    '<button type="button">Reset filters</button><label for="pr">Preset</label><input id="pr" type="text">' +
    '<label for="z">Zip code</label><input id="z" type="text" maxlength="5" inputmode="numeric">' +
    '<label for="pc">Promo code</label><input id="pc" type="text" maxlength="6" inputmode="numeric"></main>' +
    '<footer><a href="/about">Sign up for our newsletter</a></footer></body></html>',
);
routes['GET /signup-redirect'] = (_req, res) => { res.writeHead(302, { location: '/login' }); res.end(); };
routes['GET /spa-login'] = html(
  '<!doctype html><html lang="en"><head><title>SPA</title></head><body><div id="root"></div>' +
    '<script>setTimeout(()=>{document.getElementById("root").innerHTML=\'<form><label for="x">Email</label><input id="x" type="text"><label for="y">Password</label><input id="y" type="password"></form>\'},300)</script></body></html>',
);
/** OTP-only login: no password field. */
routes['GET /otp-login'] = page(
  'Verify',
  '<form><label for="oe">Phone or email</label><input id="oe" name="contact" type="text">' +
    '<label for="oc">Code</label><input id="oc" name="code" type="text" autocomplete="one-time-code" maxlength="6" inputmode="numeric">' +
    '<button type="submit">Verify</button></form>',
);
routes['GET /logout'] = (_req, res) => {
  sessions.clear();
  res.writeHead(302, { location: '/login', 'set-cookie': 'sid=; Path=/; Max-Age=0' });
  res.end();
};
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
