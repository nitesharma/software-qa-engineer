import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type Route = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;

export function html(body: string, status = 200): Route {
  return (_req, res) => {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body);
  };
}

/** Requests served by a `secureHeaders` fixture server (every response gets the recommended headers). */
const secureReqs = new WeakSet<IncomingMessage>();
export const FIXTURE_COOKIE_VALUE = 'fx-cookie-value-9d2c';
/** Default mode: a session-like cookie with no HttpOnly and no SameSite. Secure mode: a well-flagged one. */
function withCookie(inner: Route): Route {
  return (req, res) => {
    res.setHeader('set-cookie', secureReqs.has(req)
      ? `fx_sess=${FIXTURE_COOKIE_VALUE}; Path=/; HttpOnly; SameSite=Lax`
      : `fx_sess=${FIXTURE_COOKIE_VALUE}; Path=/`);
    return inner(req, res);
  };
}

/** Route table keyed by "METHOD /path". Later tasks add entries here (deliberate bugs, mock Mailpit, mock Supabase). */
export const routes: Record<string, Route> = {
  'GET /': withCookie(html(
    '<!doctype html><html lang="en"><head><title>Fixture</title><style>nav a{display:inline-block;padding:4px 8px}</style></head><body><main><h1>Fixture app</h1><nav>' +
    '<a href="/danger">Danger</a> <a href="/flaky">Flaky</a> <a href="/stream">Stream</a> <a href="/about">About</a> <a href="/products-list">Products</a> <a href="/logout">Log out</a> ' +
    '<a href="/external">External</a> <a href="/spa">SPA</a> <a href="/contact">Contact</a> <a href="/dashboard">Dashboard</a>' +
    '</nav></main><script>fetch("/api/ping")</script></body></html>',
  )),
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
    '<label for="m">Message</label><textarea id="m" name="message"></textarea><label for="t">Topic</label><input id="t" name="topic" type="text"><button type="submit">Send</button></form>',
);

routes['GET /low-contrast'] = html(
  '<!doctype html><html lang="en"><head><title>Low contrast</title></head><body style="background:#fff"><main><p style="color:#cbd5e1">Pale text on white</p></main></body></html>',
);

routes['GET /wide'] = page('Wide', '<div style="width:1200px;background:#eee">A fixed 1200px wide block</div>');
routes['GET /tiny-buttons'] = page(
  'Tiny buttons',
  '<button type="button" style="width:16px;height:16px;padding:0;border:1px solid #000"></button> ' +
    '<button type="button" style="width:16px;height:16px;padding:0;border:1px solid #000"></button>',
);

routes['GET /secret-field'] = page('Secret field', '<label for="k">Key</label><input id="k" value="sk_live_SECRET123" style="color:#cbd5e1;background:#fff">');
routes['GET /hidden-inputs'] = page(
  'Hidden inputs',
  '<a href="#main" style="position:absolute;clip:rect(0 0 0 0);width:1px;height:1px;overflow:hidden">Skip to content</a>' +
    '<label style="display:inline-block;height:30px;min-width:120px;line-height:30px;position:relative">' +
    '<input type="checkbox" style="position:absolute;opacity:0;width:1px;height:1px"> Subscribe</label>',
);
routes['GET /offcanvas'] = html(
  '<!doctype html><html lang="en"><head><title>Offcanvas</title><style>html,body{overflow-x:hidden}</style></head><body><main><h1>Offcanvas</h1>' +
    '<div style="position:absolute;left:100%;top:0;width:300px">Hidden menu</div></main></body></html>',
);
routes['GET /gradient'] = html(
  '<!doctype html><html lang="en"><head><title>Gradient</title></head><body><main><h1 style="background:linear-gradient(90deg,#000,#fff);color:#fff">Over gradient</h1></main></body></html>',
);
routes['GET /a/b'] = page('AB', '<p>one</p>');
routes['GET /a-b'] = page('A-B', '<p>two</p>');
routes['GET /members'] = (req, res) => {
  if (!sessionOf(req)) return redirect(res, '/login', 302);
  res.setHeader('cache-control', 'no-store');
  html('<!doctype html><html lang="en"><head><title>Members</title></head><body><main><h1>Members</h1><p style="color:#cbd5e1;background:#fff">Pale member text</p></main></body></html>')(req, res);
};

/** Default mode reflects any Origin with credentials (a P0 CORS bug); secure mode allows only its own origin. */
routes['GET /api/data'] = (req, res) => {
  const o = req.headers.origin;
  const own = `http://${req.headers.host}`;
  const allow = secureReqs.has(req) ? (o === own ? own : undefined) : o;
  res.writeHead(200, {
    'content-type': 'application/json',
    ...(allow ? { 'access-control-allow-origin': allow, 'access-control-allow-credentials': 'true' } : {}),
  });
  res.end('{"items":[]}');
};

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

const loginPage = (error = '') =>
  `<!doctype html><html lang="en"><head><title>Login</title></head><body><main><h1>Log in</h1>${error ? `<p role="alert">${error}</p>` : ''}` +
  `<form method="post" action="/login"><label for="e">Email</label><input id="e" name="email" type="text" autocomplete="username">` +
  `<label for="p">Password</label><input id="p" name="password" type="password" autocomplete="current-password">` +
  `<label for="rm"><input id="rm" name="remember" type="checkbox"> Remember me</label><button type="submit">Log in</button></form>` +
  `<p><a href="/reset">Forgot password?</a> <a href="/signup-bad">Sign up</a></p>` +
  `<button type="button">Continue with Google</button></main></body></html>`;

/** Test credentials accepted by the fixture login and mock Supabase token endpoint. */
export const FIXTURE_PASSWORD = 'fixture-pass';

/** Server-side session store; POST /__reset-sessions invalidates every issued sid. */
const sessions = new Set<string>();
const sessionOf = (req: IncomingMessage): string | undefined => {
  const sid = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
  return sid && sessions.has(sid) ? sid : undefined;
};
routes['POST /__reset-sessions'] = (_req, res) => { sessions.clear(); res.writeHead(204); res.end(); };

routes['GET /login'] = html(loginPage());
/** Mutable fixture state for the auth-flow tests (users, mail, reset tokens). Tests may read it to prove nothing changed. */
export const fixtureState = {
  users: new Map<string, string>(),
  mail: [] as { id: string; to: string; created: string; html: string; text: string }[],
  resetTokens: new Map<string, { email: string; used: boolean; mode: string }>(),
  /** Passwords that keep working next to the stored one (the 'keepold' reset bug). */
  altPasswords: new Map<string, Set<string>>(),
};

const origin = (req: IncomingMessage) => `http://${req.headers.host ?? 'fixture'}`;
const redirect = (res: ServerResponse, to: string, status = 303) => { res.writeHead(status, { location: to }); res.end(); };

/** Deliberately poor signup: no confirm field, autocomplete=off, no show/hide toggle, inputs outside a <form>. */
routes['GET /signup-bad'] = page(
  'Sign up',
  '<label for="se">Email</label><input id="se" name="email" type="text">' +
    '<label for="sp">Password</label><input id="sp" name="password" type="password" autocomplete="off"><button>Create account</button>',
);
const SIGNUP_GOOD = (error = '') =>
  page(
    'Sign up',
    '<form id="f" method="post" action="/signup-good" novalidate>' +
      '<label for="ge">Email</label><input id="ge" name="email" type="email" autocomplete="email">' +
      '<label for="gp">Password</label><span><input id="gp" name="password" type="password" autocomplete="new-password">' +
      '<button type="button" id="tg" aria-label="Show password">Show</button></span>' +
      '<label for="gc">Confirm password</label><input id="gc" name="confirm" type="password" autocomplete="new-password">' +
      `<p id="err" role="alert"${error ? '' : ' hidden'}>${error || 'Passwords do not match'}</p>` +
      '<button type="submit">Create account</button></form>' +
      '<script>const gp=document.getElementById("gp"),gc=document.getElementById("gc"),err=document.getElementById("err");' +
      'document.getElementById("tg").onclick=()=>{gp.type=gp.type==="password"?"text":"password"};' +
      'document.getElementById("f").onsubmit=(e)=>{if(gp.value!==gc.value){e.preventDefault();err.hidden=false}};</script>',
  );
routes['GET /signup-good'] = SIGNUP_GOOD();
routes['POST /signup-good'] = async (req, res) => {
  const form = new URLSearchParams(await readBody(req));
  const email = (form.get('email') ?? '').toLowerCase();
  if (!email || !form.get('password') || form.get('password') !== form.get('confirm')) return SIGNUP_GOOD('Check your details')(req, res);
  if (fixtureState.users.has(email)) return SIGNUP_GOOD('That email is already registered')(req, res);
  fixtureState.users.set(email, form.get('password')!);
  redirect(res, '/welcome');
};
const signupForm = (action: string, extra = '', msg = '') =>
  page(
    'Sign up',
    `<form method="post" action="${action}">${extra}` +
      '<label for="xe">Email</label><input id="xe" name="email" type="email" autocomplete="email" required>' +
      '<label for="xp">Password</label><input id="xp" name="password" type="password" autocomplete="new-password" required>' +
      '<label for="xc">Confirm password</label><input id="xc" name="confirm" type="password" autocomplete="new-password" required>' +
      `${msg ? `<p role="alert">${msg}</p>` : ''}<button type="submit">Create account</button></form>`,
  );
const createFrom = (path: string, need: string[] = []): Route => async (req, res) => {
  const form = new URLSearchParams(await readBody(req));
  const email = (form.get('email') ?? '').toLowerCase();
  if (!email || form.get('password') !== form.get('confirm') || need.some((k) => !form.get(k))) { res.statusCode = 400; return signupForm(path, '', 'Missing required fields')(req, res); }
  fixtureState.users.set(email, form.get('password') ?? '');
  redirect(res, '/welcome');
};
/** Extra required fields: name, phone, terms. */
routes['GET /signup-extra'] = signupForm(
  '/signup-extra',
  '<label for="xn">Full name</label><input id="xn" name="name" type="text" required>' +
    '<label for="xt">Phone</label><input id="xt" name="phone" type="tel" required>' +
    '<label for="xa"><input id="xa" name="terms" type="checkbox" required> I accept the terms</label>',
);
routes['POST /signup-extra'] = createFrom('/signup-extra', ['name', 'phone', 'terms']);
routes['GET /signup-captcha'] = signupForm('/signup-captcha', '<div class="g-recaptcha"></div>');
routes['POST /signup-captcha'] = createFrom('/signup-captcha');
/** Rejects every submission with a validation message. */
routes['GET /signup-reject'] = signupForm('/signup-reject');
routes['POST /signup-reject'] = (req, res) => signupForm('/signup-reject', '', 'Registration is closed')(req, res);
routes['GET /welcome'] = page('Welcome', '<p>Account created.</p>');

/** Reset flows. mode: ok | reject (password policy refuses everything) | keepold (old password keeps working) | reuse (link never expires). */
function resetFlow(prefix: string, mode: string): void {
  routes[`GET ${prefix}`] = page(
    'Reset password',
    `<form method="post" action="${prefix}"><label for="re">Email</label><input id="re" name="email" type="text" autocomplete="email"><button type="submit">Send reset link</button></form>`,
  );
  routes[`POST ${prefix}`] = async (req, res) => {
    const email = (new URLSearchParams(await readBody(req)).get('email') ?? '').toLowerCase();
    if (fixtureState.users.has(email)) {
      const token = `t${Math.random().toString(36).slice(2)}`;
      fixtureState.resetTokens.set(token, { email, used: false, mode });
      const link = `${origin(req)}${prefix}/confirm?token=${token}`;
      fixtureState.mail.push({
        id: `m${fixtureState.mail.length + 1}`, to: email, created: new Date().toISOString(),
        html: `<p><img src="https://other.example/logo.png"><a href="https://other.example/logo">Our site</a></p><p><a href="${link}">Reset your password</a></p>`,
        text: `Reset your password: ${link}`,
      });
    }
    page('Check your email', '<p>If that account exists, we sent a reset link.</p>')(req, res);
  };
  const form = (token: string) =>
    page(
      'Choose a new password',
      `<form method="post" action="${prefix}/confirm">` +
        `<input type="hidden" name="token" value="${token}">` +
        '<label for="np">New password</label><span><input id="np" name="password" type="password" autocomplete="new-password">' +
        '<button type="button" id="tg" aria-label="Show password">Show</button></span>' +
        '<label for="nc">Confirm password</label><input id="nc" name="confirm" type="password" autocomplete="new-password">' +
        '<button type="submit">Save password</button></form>' +
        '<script>const np=document.getElementById("np");document.getElementById("tg").onclick=()=>{np.type=np.type==="password"?"text":"password"};</script>',
    );
  const bad = page('Link problem', '<p role="alert">This reset link is invalid or has expired.</p>');
  routes[`GET ${prefix}/confirm`] = (req, res) => {
    const token = new URL(req.url ?? '/', 'http://fixture').searchParams.get('token') ?? '';
    const t = fixtureState.resetTokens.get(token);
    if (!t || (t.used && t.mode !== 'reuse')) { res.statusCode = 400; return bad(req, res); }
    form(token)(req, res);
  };
  routes[`POST ${prefix}/confirm`] = async (req, res) => {
    const f = new URLSearchParams(await readBody(req));
    const t = fixtureState.resetTokens.get(f.get('token') ?? '');
    if (!t || (t.used && t.mode !== 'reuse') || !f.get('password') || f.get('password') !== f.get('confirm')) { res.statusCode = 400; return bad(req, res); }
    if (t.mode === 'reject') {
      res.statusCode = 400;
      return page('Choose a new password', '<p role="alert">Password must contain a unicorn</p><form method="post"><label for="np">New password</label><input id="np" type="password"></form>')(req, res);
    }
    t.used = true;
    const pw = f.get('password')!;
    if (t.mode === 'keepold') {
      const set = fixtureState.altPasswords.get(t.email) ?? new Set<string>();
      set.add(pw);
      fixtureState.altPasswords.set(t.email, set);
    } else fixtureState.users.set(t.email, pw);
    redirect(res, '/login');
  };
}
resetFlow('/reset', 'ok');
resetFlow('/reset-reject', 'reject');
resetFlow('/reset-keepold', 'keepold');
resetFlow('/reset-reuse', 'reuse');

/** Mock Mailpit HTTP API. */
routes['GET /mailpit/api/v1/messages'] = (_req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({
    messages: [...fixtureState.mail].reverse().map((m) => ({ ID: m.id, To: [{ Address: m.to }], Created: m.created })),
  }));
};
/** Prefix routes ("METHOD /prefix/") for paths with a dynamic tail. */
export const prefixRoutes: Record<string, Route> = {
  'GET /mailpit/api/v1/message/': (req, res) => {
    const id = decodeURIComponent(new URL(req.url ?? '/', 'http://fixture').pathname.split('/').pop() ?? '');
    const m = fixtureState.mail.find((x) => x.id === id);
    res.writeHead(m ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify(m ? { ID: m.id, HTML: m.html, Text: m.text } : { error: 'not found' }));
  },
};

/** Login that only works when keydown events fired (breaks with autofill, which sets values without key events). */
routes['GET /login-keyonly'] = page(
  'Log in',
  '<form id="f" method="post" action="/login">' +
    '<label for="ke">Email</label><input id="ke" type="text" autocomplete="username">' +
    '<label for="kp">Password</label><input id="kp" type="password" autocomplete="current-password">' +
    '<input type="hidden" id="he" name="email"><input type="hidden" id="hp" name="password">' +
    '<p id="er" role="alert" hidden>Enter your email and password</p><button type="submit">Log in</button></form>' +
    '<script>const st={e:"",p:""};const ke=document.getElementById("ke"),kp=document.getElementById("kp");' +
    'ke.addEventListener("keydown",()=>setTimeout(()=>{st.e=ke.value},0));kp.addEventListener("keydown",()=>setTimeout(()=>{st.p=kp.value},0));' +
    'document.getElementById("f").onsubmit=(ev)=>{if(!st.e||!st.p){ev.preventDefault();document.getElementById("er").hidden=false;return}' +
    'document.getElementById("he").value=st.e;document.getElementById("hp").value=st.p};</script>',
);
/** Login that tells an unknown email apart from a wrong password. */
routes['GET /login-leaky'] = html(loginPage().replace('action="/login"', 'action="/login-leaky"'));
routes['POST /login-leaky'] = async (req, res) => {
  const form = new URLSearchParams(await readBody(req));
  const email = (form.get('email') ?? '').toLowerCase();
  if (!fixtureState.users.has(email) && email !== 'u@example.com') return html(loginPage('No account found for that email'), 401)(req, res);
  return html(loginPage('Wrong password'), 401)(req, res);
};

/** Redirect fixtures for auth-matrix. */
routes['GET /to-403'] = (_req, res) => redirect(res, '/403', 302);
routes['GET /403'] = page('Forbidden', '<p>You do not have access.</p>');
routes['GET /to-home'] = (_req, res) => redirect(res, '/', 302);
/** Signup form with no submit control at all. */
routes['GET /signup-nobutton'] = page(
  'Sign up',
  '<form><label for="nb">Email</label><input id="nb" type="email" autocomplete="email"><label for="np1">Password</label><input id="np1" type="password" autocomplete="new-password"><label for="np2">Confirm password</label><input id="np2" type="password" autocomplete="new-password"></form>',
);

/** Private-page patterns that are not a plain redirect when there is no session. */
routes['GET /spa-private'] = (req, res) => {
  const body = sessionOf(req)
    ? '<h1>Private</h1>'
    : '<h1>Loading</h1><script>setTimeout(()=>location.replace("/login"),200)</script>';
  res.setHeader('cache-control', 'no-store');
  page('Private', body)(req, res);
};
routes['GET /private-401'] = (req, res) => {
  if (!sessionOf(req)) {
    res.writeHead(401, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html lang="en"><head><title>Sign in required</title></head><body><main><p>Please sign in.</p></main></body></html>');
    return;
  }
  page('Private', '<h1>Private</h1>')(req, res);
};
/** Accepts any signup, even with mismatched passwords. */
routes['GET /signup-lax'] = signupForm('/signup-lax');
routes['POST /signup-lax'] = async (req, res) => {
  const f = new URLSearchParams(await readBody(req));
  fixtureState.users.set((f.get('email') ?? '').toLowerCase(), f.get('password') ?? '');
  redirect(res, '/welcome');
};

routes['GET /admin'] = (req, res) => {
  if (!sessionOf(req)) return redirect(res, '/login', 302);
  page('Admin', '<p>Admin console.</p>')(req, res);
};
routes['GET /billing'] = (req, res) => {
  if (!sessionOf(req)) return redirect(res, '/login', 302); // anonymous lands on the login page with HTTP 200
  page('Billing', '<p>Invoices.</p>')(req, res);
};

/** Pages with look-alike text that must not produce signals. */
routes['GET /login-noisy'] = html(
  '<!doctype html><html lang="en"><head><title>Noisy</title></head><body><main><h1>Welcome</h1>' +
    '<button type="button">Reset filters</button><label for="pr">Preset</label><input id="pr" type="text">' +
    '<label for="z">Zip code</label><input id="z" type="text" maxlength="5" inputmode="numeric">' +
    '<label for="pc">Promo code</label><input id="pc" type="text" maxlength="6" inputmode="numeric"></main>' +
    '<footer><a href="/about">Sign up for our newsletter</a></footer></body></html>',
);
/** A login card whose own <footer> holds the sign-up link (must be detected), next to a site footer newsletter link (must not). */
routes['GET /login-card'] = html(
  '<!doctype html><html lang="en"><head><title>Log in</title></head><body><main><div class="card"><h1>Log in</h1>' +
    '<form method="post" action="/login"><label for="ce">Email</label><input id="ce" name="email" type="email" autocomplete="username">' +
    '<label for="cp">Password</label><input id="cp" name="password" type="password" autocomplete="current-password"><button type="submit">Log in</button></form>' +
    '<footer>Don\'t have an account? <a href="/signup">Sign up</a></footer></div></main>' +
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
  const email = (form.get('email') ?? '').toLowerCase();
  const registered = fixtureState.users.get(email);
  const given = form.get('password') ?? '';
  const valid = registered !== undefined ? given === registered || !!fixtureState.altPasswords.get(email)?.has(given) : given === FIXTURE_PASSWORD;
  if (valid && email) {
    const sid = `s${Math.random().toString(36).slice(2)}`;
    sessions.add(sid);
    // "Remember me" makes the cookie persistent; otherwise it is a session cookie.
    const persist = form.get('remember') ? '; Max-Age=2592000' : '';
    res.writeHead(303, { location: '/dashboard', 'set-cookie': `sid=${sid}; Path=/; HttpOnly${persist}` });
    res.end();
    return;
  }
  html(loginPage('Invalid credentials'), 401)(req, res);
};
routes['GET /dashboard'] = (req, res) => {
  if (!sessionOf(req)) return redirect(res, '/login', 302);
  res.setHeader('cache-control', 'no-store');
  html('<!doctype html><html lang="en"><head><title>Dashboard</title></head><body><main><h1>Dashboard</h1><p>Private account data.</p><a href="/logout">Log out</a></main></body></html>')(req, res);
};
routes['POST /auth/v1/token'] = async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://fixture');
  const body = JSON.parse((await readBody(req)) || '{}') as { email?: string; password?: string };
  const ok = url.searchParams.get('grant_type') === 'password' && req.headers.apikey && body.password === FIXTURE_PASSWORD;
  res.writeHead(ok ? 200 : 400, { 'content-type': 'application/json' });
  res.end(JSON.stringify(ok
    ? { access_token: `fixture-access.${Buffer.from(body.email ?? '').toString('base64url')}`, refresh_token: 'fixture-refresh', token_type: 'bearer', expires_in: 3600, user: { id: 'u1', email: body.email } }
    : { error: 'invalid_grant', error_description: 'Invalid login credentials' }));
};

const SECURE_HEADERS: Record<string, string> = {
  'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
};

/** `secureHeaders: true` adds the recommended headers to every response and fixes the cookie and CORS bugs. */
/** Contact form submissions (Task 10 fuzz). The reply echoes `message` unescaped (XSS) and a name over 255 chars is a 500. */
export const fixtureContacts: Record<string, string>[] = [];
routes['POST /contact'] = async (req, res) => {
  const form = Object.fromEntries(new URLSearchParams(await readBody(req)));
  if ((form.name ?? '').length > 255) { res.writeHead(500, { 'content-type': 'text/plain' }); res.end('column too long'); return; }
  if (!form.email) {
    html(`<!doctype html><html lang="en"><head><title>Contact</title></head><body><main><p role="alert">Email is required</p></main></body></html>`, 400)(req, res);
    return;
  }
  fixtureContacts.push(form);
  html(`<!doctype html><html lang="en"><head><title>Thanks</title></head><body><main><h1>Thanks</h1><p>We got: ${form.message ?? ''}</p></main></body></html>`)(req, res);
};
const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
routes['GET /search'] = (req, res) => {
  const q = new URL(req.url ?? '/', 'http://fixture').searchParams.get('q') ?? '';
  html(`<!doctype html><html lang="en"><head><title>Search</title></head><body><main><form id="search" action="/search" method="get">` +
    `<label for="q">Search</label><input id="q" name="q" type="search"><button>Go</button></form><p>Results for ${esc(q)}</p></main></body></html>`)(req, res);
};
routes['GET /checkout'] = page('Checkout', '<form id="pay" method="post" action="/checkout"><label for="c">Card number</label><input id="c" name="cardNumber"><label for="z">ZIP</label><input id="z" name="zip"><button>Pay</button></form>');

/** Mock PostgREST (Task 11). Anonymous can read orders (bug); A and B see the same orders (bug); profiles are per user. */
const sbUser = (req: IncomingMessage): string | null => {
  const tok = /^Bearer fixture-access\.(.+)$/.exec(req.headers.authorization ?? '')?.[1];
  return tok ? Buffer.from(tok, 'base64url').toString('utf8') : null;
};
const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
routes['GET /rest/v1/'] = (req, res) => {
  if (!req.headers.apikey) return json(res, 401, { message: 'No API key found in request' });
  json(res, 200, { swagger: '2.0', paths: { '/': {}, '/profiles': {}, '/orders': {}, '/products': {}, '/rpc/do_thing': {} } });
};
prefixRoutes['GET /rest/v1/'] = (req, res) => {
  if (!req.headers.apikey) return json(res, 401, { message: 'No API key found in request' });
  const table = new URL(req.url ?? '/', 'http://fixture').pathname.replace('/rest/v1/', '');
  const user = sbUser(req);
  if (table === 'products') return json(res, 200, [{ id: 1, name: 'Bone' }, { id: 2, name: 'Ball' }]);
  if (table === 'orders') return json(res, 200, [{ id: 10, total: 5 }, { id: 11, total: 7 }]);
  if (table === 'profiles') return json(res, 200, user ? [{ email: user }] : []);
  json(res, 404, { message: 'relation does not exist' });
};

/** Performance fixtures (Task 12). */
routes['GET /slow-api'] = async (_req, res) => {
  await new Promise((r) => setTimeout(r, 1500));
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end('{"ok":true}');
};
const BIG_JS = `/* ${'x'.repeat(1_200_000)} */\nwindow.big = 1;`;
routes['GET /big.js'] = (_req, res) => { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(BIG_JS); };
routes['GET /heavy'] = page('Heavy', '<p>Loads a big script and a slow API.</p><script src="/big.js"></script><script>fetch("/slow-api")</script>');

export async function startFixtureServer(opts: { secureHeaders?: boolean; port?: number } = {}): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer(async (req, res) => {
    if (opts.secureHeaders) {
      secureReqs.add(req);
      for (const [k, v] of Object.entries(SECURE_HEADERS)) res.setHeader(k, v);
    }
    const path = new URL(req.url ?? '/', 'http://fixture').pathname;
    const prefix = Object.keys(prefixRoutes).find((k) => `${req.method} ${path}`.startsWith(k));
    const route = routes[`${req.method} ${path}`] ?? (prefix ? prefixRoutes[prefix] : undefined);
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
  await new Promise<void>((r) => server.listen(opts.port ?? 0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}

// `npx tsx test/fixtures/server.ts --port 4555` serves the fixture app for manual smoke tests.
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const i = process.argv.indexOf('--port');
  const port = i > 0 ? Number(process.argv[i + 1]) : 4555;
  startFixtureServer({ port }).then((s) => console.log(`fixture app on ${s.url}`));
}
