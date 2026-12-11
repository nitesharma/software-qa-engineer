# QA Toolkit Phase 1 (Web Core) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the `software-qa-engineer` repo into a `/qa` Claude Code skill. It runs deterministic web QA scripts against my own builds, enforces ask-before-changing-data, tests only the auth modules an app has, runs AI-proposed personas and scenarios once I've approved them, saves flows as Playwright tests, and writes one evidence-backed report.

**Architecture:** `SKILL.md` is the orchestrator Claude follows. All deterministic work lives in one TypeScript CLI, `scripts/src/cli.ts` (`qa-tools <command>`). Each scan command reads `.qa/config.json` from the target project and writes `ScanResult` JSON into `.qa/runs/<runId>/results/`. `report` merges those results into `report.md`. Writes to the app are gated in code by `.qa/runs/<runId>/approval.json`, which Claude writes only after I say yes in chat.

**Tech Stack:** Node 24, TypeScript, `tsx`, Playwright (chromium), `@axe-core/playwright`, `lighthouse` + `chrome-launcher`, `zod`, `gray-matter`, `@clerk/testing`, `vitest`.

**Spec:** `docs/superpowers/specs/2026-12-11-qa-toolkit-design.md`

## Global Constraints

- Any create, edit or delete needs my approval first, on every environment. Production needs a second confirmation naming the host and is limited to records the tool creates itself.
- Production extra rules: only edit or delete records the tool created in that run (prefix `qa-test-<run id>`); fuzzing and security probes stay off unless approved separately; payment flows stop before the final charge.
- Never, on any environment: real payment cards, or emails/SMS to real people.
- Passwords and keys live only in `.qa/.env` (git-ignored) and are never printed to stdout or written into results or the report.
- Modules the app doesn't have are skipped and never reported as bugs.
- No personas or scenarios ship with the tool. Only files with `status: approved` run.
- Generated Playwright tests use role-based locators and never use fixed sleeps (`waitForTimeout` is banned).
- Scores are computed from verified findings with the fixed formula in Task 14, never judged by the AI.
- Severity scale is P0–P3 (Critical/High/Medium/Low map 1:1).
- `/qa` never starts or deploys anything remote. It may start the project's local dev script only.
- Unknown hosts are classified as `production` (safe default).
- `.qa/runs/` and `.qa/.env` are added to the target project's `.gitignore`.

## Review Focus

1. **Crawler hits a logout link or an external domain.** Expected: links matching `crawl.exclude` (default logout/sign-out paths) and other origins are never visited, so the role's session survives the crawl. Test in Task 5.
2. **A protected page redirects to the login page with HTTP 200.** Expected: auth-matrix counts a landing URL equal to the login page (or containing `login`/`signin`) as *denied*, not allowed. Test in Task 7.
3. **Thousands of query-string variants (`/product?id=1..5000`).** Expected: the crawler dedupes by path plus sorted query *keys* and stops at `crawl.maxPages`. Test in Task 5.
4. **A fuzz payload triggers `alert()` or navigates away.** Expected: the dialog is dismissed and recorded as a P0 XSS finding with the payload, and fuzzing continues with the next field instead of hanging. Test in Task 10.
5. **SPA routes reached only through `history.pushState`, not `<a href>`.** Expected: discover records URLs observed after clicking in-page buttons and navigation entries, and warns `"few routes found"` when it finds fewer than 3 routes. Test in Task 5.

---

## File Structure

```
SKILL.md                                   rewritten: /qa orchestrator (Task 15)
references/
  ui-contrast-and-design-system-audit.md   points to scripts/src/browser/contrast-scan.js (Task 4)
  auth-and-session-checks.md               new (Task 15)
  persona-guide.md                         new: dimensions + review protocol (Task 15)
  stack-notes/{supabase,clerk,nextjs,shopify}.md   new (Task 15)
templates/qa-audit-report.md               adds persona grid + unverified + cleanup sections (Task 14)
install.sh                                 symlink + npm install + playwright install (Task 15)
scripts/
  package.json, tsconfig.json, vitest.config.ts
  src/cli.ts                               command dispatcher
  src/lib/config.ts                        QaConfig schema, loadConfig, classifyEnvironment, loadSecrets
  src/lib/run.ts                           createRun, openRun, Ctx
  src/lib/result.ts                        Finding/ScanResult schemas, runScan, writeResult, readResults
  src/lib/approval.ts                      Approval, readApproval, writeApproval, can, testLabel, recordCreated
  src/lib/browser.ts                       launchBrowser, sessionFor (storage state per role)
  src/lib/devserver.ts                     ensureServer, stopServer
  src/lib/payloads.ts                      fuzz payloads (from references/boundary-fuzzing-payloads.md)
  src/lib/mailpit.ts                       latestMessageTo, extractFirstLink
  src/lib/personas.ts                      Persona/Scenario schemas, loadPersonas, loadScenarios, setStatus
  src/browser/contrast-scan.js             the contrast script (single source)
  src/commands/{init,new-run,approve,serve,discover,auth-detect,auth-flows,auth-matrix,a11y,headers,fuzz,rls,perf,stack,replay,personas,record-scenario,cleanup,report}.ts
  test/fixtures/server.ts                  fixture app with deliberate bugs + mock Mailpit + mock Supabase
  test/global-setup.ts                     starts fixture server, provides URL via inject('fixtureUrl')
  test/helpers.ts                          makeProject(config) → temp project dir with .qa/config.json
  test/*.test.ts
```

Every command module exports `run(args: ParsedArgs): Promise<void>`. Scan commands wrap their work in `runScan` (Task 1).

---

### Task 1: Package scaffold, config, run context, results, fixture server

**Files:**
- Create: `scripts/package.json`, `scripts/tsconfig.json`, `scripts/vitest.config.ts`, `scripts/src/cli.ts`, `scripts/src/lib/config.ts`, `scripts/src/lib/run.ts`, `scripts/src/lib/result.ts`, `scripts/src/commands/new-run.ts`, `scripts/test/fixtures/server.ts`, `scripts/test/global-setup.ts`, `scripts/test/helpers.ts`, `scripts/test/core.test.ts`
- Modify: `.gitignore` (add `scripts/node_modules/`)

**Interfaces:**
- Produces:
  - `QaConfig` (zod-inferred) with fields: `baseUrl: string`, `environment?: 'local'|'staging'|'production'`, `stagingHosts: string[]` (default `[]`), `devCommand?: string`, `viewports: {name: string; width: number; height: number}[]` (default `[{name:'mobile',width:390,height:844},{name:'desktop',width:1280,height:800}]`), `crawl: {maxPages: number; exclude: string[]}` (defaults `50`, `['/logout','/log-out','/signout','/sign-out','/api/auth/signout']`), `roles: Role[]`, `auth: {pages: {login?: string; signup?: string; reset?: string}; modules: AuthModule[]; mailpitUrl?: string}`, `access: {role: string; allow: string[]; deny: string[]}[]` (default `[]`), `supabase?: {url: string; anonKeyEnv: string; publicTables: string[]}`, `forms: {skip: string[]}` (default `[]`).
  - `Role = {name: string; auth: 'none'|'ui-form'|'supabase-password'|'clerk-testing-token'; usernameEnv?: string; passwordEnv?: string; home?: string}`
  - `AuthModuleName = 'email-password'|'signup'|'reset-password'|'otp'|'magic-link'|'social'|'sso'|'remember-me'|'logout'|'email-verification'`; `AuthModule = {name: AuthModuleName; confirmed: boolean; evidence: string[]}`
  - `loadConfig(projectDir: string): Promise<QaConfig>`. Throws `ConfigError` whose message includes the zod path.
  - `classifyEnvironment(cfg: QaConfig): 'local'|'staging'|'production'`
  - `loadSecrets(projectDir: string): Promise<Record<string,string>>` parses `.qa/.env` (`KEY=value`, `#` comments).
  - `Ctx = {projectDir: string; runId: string; runDir: string; config: QaConfig; env: 'local'|'staging'|'production'; secrets: Record<string,string>}`
  - `createRun(projectDir: string): Promise<Ctx>`; `openRun(projectDir: string, runId: string): Promise<Ctx>`
  - `Finding = {id: string; title: string; severity: 'P0'|'P1'|'P2'|'P3'; category: 'functional'|'ui'|'ux'|'a11y'|'security'|'auth'|'performance'|'persona-content'|'regression'; verified: boolean; route?: string; viewport?: string; persona?: string; steps: string[]; expected: string; actual: string; evidence: {screenshots?: string[]; requests?: {method: string; url: string; status?: number}[]; console?: string[]; selector?: string; computed?: Record<string,string>}; suggestedFix?: string; tags: string[]}`
  - `ScanResult = {scan: string; status: 'ok'|'skipped'|'error'; skippedReason?: string; error?: string; startedAt: string; finishedAt: string; findings: Finding[]; data?: unknown}`
  - `runScan(name: string, ctx: Ctx, fn: (ctx: Ctx) => Promise<{findings: Finding[]; data?: unknown; skippedReason?: string}>): Promise<ScanResult>` writes `results/<name>.json`, catches throws as `status:'error'`, and sets `status:'skipped'` when `skippedReason` is returned.
  - `readResults(runDir: string): Promise<ScanResult[]>`
  - CLI: `npx tsx scripts/src/cli.ts <command> --project <dir> [--run <id>] [flags]`. Unknown command exits 2 and prints the command list. `new-run` prints `{"runId": "..."}`.
  - Fixture server: `startFixtureServer(): Promise<{url: string; close(): Promise<void>}>`. Later tasks add routes to it.

- [ ] **Step 1: Write the failing tests** in `scripts/test/core.test.ts`

```ts
test('classifyEnvironment', () => {
  const c = (baseUrl: string, extra = {}) => classifyEnvironment(parseConfig({ baseUrl, roles: [], auth: { pages: {}, modules: [] }, ...extra }));
  expect(c('http://localhost:3000')).toBe('local');
  expect(c('http://127.0.0.1:5173')).toBe('local');
  expect(c('http://shop.test')).toBe('local');
  expect(c('https://app.example.com', { stagingHosts: ['app.example.com'] })).toBe('staging');
  expect(c('https://staging.example.com')).toBe('production'); // not listed → safe default
  expect(c('https://x.example.com', { environment: 'staging' })).toBe('staging');
});
test('loadConfig reports the bad field', async () => {
  const dir = await makeProject({ baseUrl: 'not a url' });
  await expect(loadConfig(dir)).rejects.toThrow(/baseUrl/);
});
test('runScan writes result and converts throw to error', async () => {
  const ctx = await createRun(await makeProject(minimalConfig()));
  const r = await runScan('boom', ctx, async () => { throw new Error('x'); });
  expect(r.status).toBe('error');
  expect((await readResults(ctx.runDir)).map(x => x.scan)).toEqual(['boom']);
});
test('loadSecrets parses .qa/.env', async () => {
  const dir = await makeProject(minimalConfig(), { '.qa/.env': '# c\nADMIN_PASSWORD=s3cret\n' });
  expect(await loadSecrets(dir)).toEqual({ ADMIN_PASSWORD: 's3cret' });
});
```

`parseConfig` is the exported zod parse used inside `loadConfig`. `makeProject(config, extraFiles?)` and `minimalConfig()` live in `test/helpers.ts`, and `minimalConfig()` uses the fixture URL from `inject('fixtureUrl')`.

- [ ] **Step 2: Run** `cd scripts && npm install && npx vitest run test/core.test.ts`. Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** the files listed above. `runId` format is `YYYYMMDD-HHmmss-<4 lowercase hex>`. `createRun` creates `runDir/results` and `runDir/evidence`. The fixture server is a plain `node:http` server on port 0. It starts with only `GET /` returning a small HTML page.
- [ ] **Step 4: Run** `npx vitest run test/core.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `git add scripts .gitignore && git commit -m "feat(qa): scaffold qa-tools CLI, config, run context, results"`

---

### Task 2: Approval gate, test-data tagging, cleanup list

**Files:**
- Create: `scripts/src/lib/approval.ts`, `scripts/src/commands/approve.ts`, `scripts/src/commands/cleanup.ts`, `scripts/test/approval.test.ts`

**Interfaces:**
- Consumes: `Ctx`, `openRun` (Task 1).
- Produces:
  - `Approval = {create: boolean; edit: boolean; delete: boolean; fuzz: boolean; security: boolean; productionHost?: string; approvedAt?: string}`
  - `readApproval(runDir: string): Promise<Approval>` returns all `false` if the file is missing.
  - `writeApproval(runDir: string, a: Approval): Promise<void>`
  - `can(ctx: Ctx, a: Approval, action: 'create'|'edit'|'delete'|'fuzz'|'security'): {ok: true} | {ok: false; reason: string}`
  - `testLabel(runId: string): string` returns `qa-test-<runId>`.
  - `recordCreated(ctx: Ctx, item: {kind: string; label: string; locator: string; via: 'ui'|'api'}): Promise<void>` appends to `runDir/created.jsonl`.
  - `markDeleted(runDir: string, locator: string): Promise<void>`
  - `listCreated(runDir: string): Promise<(CreatedItem & {deleted: boolean})[]>` where `CreatedItem = {kind: string; label: string; locator: string; via: 'ui'|'api'}`
  - CLI: `approve --run <id> [--create] [--edit] [--delete] [--fuzz] [--security] [--production-host <host>]`; `cleanup --run <id>` prints the list; `cleanup --run <id> --mark-deleted <locator>`.

- [ ] **Step 1: Write the failing tests**

```ts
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
  const ctx = await runFor('https://shop.example.com');           // classifies production
  const a = { create: true, edit: true, delete: true, fuzz: true, security: true };
  expect(can(ctx, a, 'create')).toEqual({ ok: false, reason: 'production not confirmed for shop.example.com' });
  expect(can(ctx, { ...a, productionHost: 'shop.example.com' }, 'create').ok).toBe(true);
});
test('created items are listed and can be marked deleted', async () => {
  const ctx = await localRun();
  await recordCreated(ctx, { kind: 'order', label: testLabel(ctx.runId), locator: '/orders/9', via: 'ui' });
  await markDeleted(ctx.runDir, '/orders/9');
  expect(await listCreated(ctx.runDir)).toMatchObject([{ locator: '/orders/9', deleted: true }]);
  expect(testLabel('20261211-101500-ab12')).toBe('qa-test-20261211-101500-ab12');
});
```

- [ ] **Step 2: Run** `npx vitest run test/approval.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `markDeleted(runDir, locator)` appends a `{locator, deleted: true}` line, and `listCreated` folds those lines. A delete or edit that targets something without the `qa-test-` label is Claude's responsibility under SKILL.md. The code gate is per category.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(qa): approval gate and test-data tracking"`

---

### Task 3: `init`, dev server, browser sessions per role

**Files:**
- Create: `scripts/src/commands/init.ts`, `scripts/src/commands/serve.ts`, `scripts/src/lib/devserver.ts`, `scripts/src/lib/browser.ts`, `scripts/test/init-sessions.test.ts`
- Modify: `scripts/test/fixtures/server.ts` (add `GET/POST /login` setting cookie `sid`, `GET /dashboard` requiring `sid`, mock `POST /auth/v1/token?grant_type=password`)

**Interfaces:**
- Consumes: `loadConfig`, `Ctx`, `loadSecrets`.
- Produces:
  - CLI `init --project <dir> --base-url <url>` creates `.qa/config.json` (only if absent), `.qa/personas/`, `.qa/scenarios/`, `.qa/tests/web/playwright.config.ts` (testDir `.`, `use.baseURL` from config, `reporter` json), and an empty `.qa/.env`. It appends `.qa/runs/` and `.qa/.env` to the project `.gitignore` if missing, then prints `{"created": [...], "devCommand": "npm run dev"|null}`. `devCommand` comes from the `dev` script in `package.json`, else `start`, else null.
  - `ensureServer(ctx: Ctx): Promise<{started: boolean; pid?: number}>` returns `started:false` if `baseUrl` already responds (any HTTP status). Otherwise it spawns `config.devCommand`, polls every 500ms for up to 60s, and writes `runDir/devserver.pid`. It never runs for env `production`, and throws `"refusing to start a server for a non-local baseUrl"` for anything that isn't local.
  - `stopServer(ctx: Ctx): Promise<void>`. CLI: `serve start|stop --run <id>`.
  - `launchBrowser(): Promise<Browser>` (chromium; `ignoreHTTPSErrors` only when env is local).
  - `sessionFor(ctx: Ctx, browser: Browser, role: string, viewport?: {width: number; height: number}): Promise<BrowserContext>`. It caches storage state at `runDir/sessions/<role>.json`. Strategies:
    - `none`: no login.
    - `ui-form`: goto `auth.pages.login`, fill by label/role (`getByLabel(/email|username/i)`, `getByLabel(/password/i)`), submit, wait for URL change.
    - `supabase-password`: POST `<supabase.url>/auth/v1/token?grant_type=password` with the anon key, then set localStorage `sb-<project ref>-auth-token` to the JSON session.
    - `clerk-testing-token`: `@clerk/testing/playwright` `setupClerkTestingToken` + `clerk.signIn`, which needs `CLERK_SECRET_KEY` in secrets.
  - It throws `SessionError(role, reason)` when the login doesn't land.

- [ ] **Step 1: Write the failing tests:**
  - `init` creates the listed files and `.gitignore` lines, is idempotent (a second run doesn't duplicate the `.gitignore` lines or overwrite config), and detects `npm run dev` from a fixture `package.json`.
  - `ensureServer` returns `{started:false}` when the fixture URL is up, and rejects for `https://shop.example.com`.
  - `sessionFor(ctx, b, 'user')` with `ui-form` reaches `/dashboard` with status 200, and a second call reuses `sessions/user.json` (the file's mtime is unchanged).
  - `supabase-password` sets the localStorage key from the mock token response.
  - A wrong password throws `SessionError`.
- [ ] **Step 2: Run** `npx vitest run test/init-sessions.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** No test for `clerk-testing-token` (needs a real Clerk instance); mark it in `references/stack-notes/clerk.md` (Task 15) as manually verified.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(qa): init, local dev server, per-role sessions"`

---

### Task 4: Shared payloads and contrast script modules

**Files:**
- Create: `scripts/src/lib/payloads.ts`, `scripts/src/browser/contrast-scan.js`, `scripts/test/payloads.test.ts`
- Modify: `references/ui-contrast-and-design-system-audit.md` (replace the inline script with a pointer to `scripts/src/browser/contrast-scan.js`, keeping the "Limits" paragraph)

**Interfaces:**
- Produces:
  - `payloads: Record<'empty'|'whitespace'|'long'|'special'|'unicode'|'xss'|'sqli'|'template'|'numeric'|'date', string[]>`, values taken verbatim from `references/boundary-fuzzing-payloads.md`, with `long` = `'A'.repeat(2000)` and the `"\n\r\t"` entry as real control characters.
  - `XSS_MARKER = 'qa-xss-7f3a'`; the xss payloads call `alert('qa-xss-7f3a')` so a dialog can be attributed.
  - `contrast-scan.js` is the IIFE from the current reference doc, exporting nothing. It is loaded with `page.addScriptTag({path})`-free evaluation via `page.evaluate(fs.readFileSync(path,'utf8'))`.
- [ ] **Step 1: Write the failing test.** `payloads.xss.every(p => p.includes(XSS_MARKER))`; `payloads.long[0].length === 2000`; `payloads.whitespace` includes `'\n\r\t'` as 3 characters. Evaluating `contrast-scan.js` in a Playwright page on `/low-contrast` (add it to the fixture: `#cbd5e1` text on white) returns `totalFailures >= 1`, with the failure's `ratio` equal to `1.48`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Copy the script verbatim from the reference doc into the `.js` file.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(qa): shared fuzz payloads and contrast scan module"`

---

### Task 5: `discover`

**Files:**
- Create: `scripts/src/commands/discover.ts`, `scripts/test/discover.test.ts`
- Modify: fixture server: pages `/`, `/about`, `/products?id=1..200` (linked from `/products-list`), `/logout` (clears `sid`), `/external` linking to `https://example.org`, `/spa` with a button that `history.pushState`s to `/spa/settings`, `/contact` with a form (name, email, message; required on email).

**Interfaces:**
- Consumes: `sessionFor`, `runScan`, `Ctx`.
- Produces: `results/discover.json` with `data: DiscoverData`:
  `DiscoverData = {byRole: Record<string, {routes: string[]; forms: FormInfo[]; api: {method: string; url: string; status: number; ms: number; bytes: number}[]}>; warnings: string[]}`
  `FormInfo = {route: string; selector: string; action: string|null; method: string; inForm: boolean; fields: {name: string|null; label: string|null; type: string; required: boolean; autocomplete: string|null}[]}`
  CLI: `discover --run <id> [--roles a,b]` (default: every configured role plus `anonymous`).
- [ ] **Step 1: Write the failing tests** (Review Focus 1, 3, 5):

```ts
test('does not follow logout or external links', async () => {
  const d = await discoverAs('user');
  expect(d.routes).not.toContain('/logout');
  expect(d.routes.some(r => r.startsWith('http'))).toBe(false);
  expect(d.routes).toContain('/dashboard'); // session survived
});
test('dedupes query variants and honours maxPages', async () => {
  const d = await discoverAs('anonymous', { crawl: { maxPages: 10 } });
  expect(d.routes.filter(r => r.startsWith('/products?')).length).toBe(1);
  expect(d.routes.length).toBeLessThanOrEqual(10);
});
test('records pushState routes', async () => {
  expect((await discoverAs('anonymous')).routes).toContain('/spa/settings');
});
test('captures forms with field metadata', async () => {
  const f = (await discoverAs('anonymous')).forms.find(f => f.route === '/contact')!;
  expect(f.fields.find(x => x.name === 'email')).toMatchObject({ type: 'email', required: true });
});
test('warns when few routes found', async () => {
  const r = await discoverOnSinglePageSite();
  expect(r.warnings).toContain('few routes found');
});
```

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Crawl breadth-first over the same origin. Skip any path matching `crawl.exclude` (prefix match).
  - Dedupe on key = `pathname + '?' + sorted query keys`. Stop at `maxPages`.
  - On each page, click up to 5 `button:not([type=submit])` elements outside forms and record any URL changes. Collect `page.on('response')` for `fetch`/`xhr` requests.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(qa): discover routes, forms and API calls per role"`

---

### Task 6: `auth-detect`

**Files:**
- Create: `scripts/src/commands/auth-detect.ts`, `scripts/test/auth-detect.test.ts`
- Modify: fixture: `/login` with an email+password form, a "Forgot password?" link to `/reset`, a "Remember me" checkbox, and a "Continue with Google" button; `/signup-bad`; `/reset` (see Task 7). Test projects get `package.json` and `supabase/config.toml` files through `makeProject` extra files.

**Interfaces:**
- Consumes: `Ctx`, `launchBrowser`.
- Produces: `results/auth-detect.json` with `data: {modules: AuthModule[]}` (all `confirmed: false`). Each module carries `evidence` strings such as `"package.json: @supabase/supabase-js"`, `"/login: link 'Forgot password?'"`, `"supabase/config.toml: [auth.external.google] enabled = true"`.
  - CLI: `auth-detect --run <id>` (writes results only). `auth-detect --project <dir> --confirm email-password,reset-password,...` writes `config.auth.modules` with `confirmed: true` for the listed modules, drops the rest, and keeps their evidence.
- Detection signals:
  - **Code:** package.json deps (`@clerk/*`, `@supabase/*`, `next-auth`, `firebase`, `@auth0/*`); `supabase/config.toml` (`[auth.email] enable_signup`, `[auth.external.<p>] enabled`, `[auth.sms] enable_signup`).
  - **UI on `auth.pages.*`:** `input[type=password]` → email-password; `autocomplete=one-time-code` or a 4–8 digit-code input → otp; text matching `/forgot|reset/i` → reset-password; `/sign ?up|create account|register/i` → signup; `/continue with|sign in with (google|github|apple|facebook|microsoft)/i` → social; `/remember me|keep me signed in/i` → remember-me; `/magic link|email me a link/i` → magic-link; `/sso|single sign-on/i` → sso.
- [ ] **Step 1: Write the failing tests:**
  - The fixture returns exactly `{email-password, reset-password, remember-me, social, signup}` with non-empty evidence.
  - A project with only an OTP page returns `['otp']` and no `email-password`.
  - `--confirm otp` writes `[{name:'otp', confirmed:true, evidence:[...]}]` to config.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(qa): detect which auth modules an app actually has"`

---

### Task 7: `auth-flows` and `auth-matrix`

**Files:**
- Create: `scripts/src/commands/auth-flows.ts`, `scripts/src/commands/auth-matrix.ts`, `scripts/src/lib/mailpit.ts`, `scripts/test/auth-flows.test.ts`, `scripts/test/auth-matrix.test.ts`
- Modify: the fixture gets these pages:
  - `/signup-bad`: no confirm field, `autocomplete="off"` on password, no show/hide toggle, inputs not inside `<form>`.
  - `/signup-good`: confirm field with a mismatch error, toggle button `aria-label="Show password"`, `autocomplete="new-password"`.
  - `/login`: `autocomplete="current-password"`. Login works only on `keydown` events in variant `/login-keyonly`.
  - `/reset`: posts to a mock mail store.
  - Mock Mailpit at `/mailpit/api/v1/messages` and `/mailpit/api/v1/message/<id>`.
  - `/admin`: returns 200 for any logged-in user (deliberate bug).
  - `/billing`: redirects anonymous users to `/login` with 200 (Review Focus 2).

**Interfaces:**
- Consumes: `sessionFor`, `can`, `readApproval`, `recordCreated`, `testLabel`, `runScan`, `config.auth.modules` (confirmed only).
- Produces:
  - `latestMessageTo(mailpitUrl: string, to: string, sinceMs: number): Promise<{id: string; html: string; text: string} | null>`; `extractFirstLink(html: string, baseUrl: string): string | null`.
  - `results/auth-flows.json`: findings with category `auth`, plus `data: {tested: AuthModuleName[]; skipped: {module: AuthModuleName; reason: string}[]; manual: string[]}`.
  - `results/auth-matrix.json`: `data: {matrix: {role: string; route: string; expected: 'allow'|'deny'|'unspecified'; actual: 'allow'|'deny'}[]}`.

**auth-flows checks** run only for modules with `confirmed: true`.

*Structural checks (read-only):*

| Check | Finding when it fails |
|---|---|
| Confirm-password field on signup/reset | Missing: P2 |
| Mismatched confirm values | Not blocked: P1 |
| Show/hide toggle | Missing: P3. Doesn't switch `type`, or no accessible name: P2. Not keyboard reachable: P2. |
| Password field outside a `<form>` | P3 |
| `autocomplete` values: `username`/`email`, `current-password` (login), `new-password` (signup/reset) | Wrong or missing: P3. `autocomplete="off"` on a password field: P2. |

*Autofill-style login:*
- Set values with `locator.evaluate(el => { el.value = v; el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})) })`, then submit.
- Failing to log in is P1, with the description "login breaks with browser/password-manager autofill".
- The report notes that a real password manager's save prompt was not tested, under `manual`.

*Steps that change data* (each is gated by `can(...)`; if not approved, the step is listed in `skipped` with the reason):
- **Signup** with `testLabel` in the email local part (`qa-test-<runId>@example.test`). After a successful signup, `recordCreated` is called.
- **Reset password** through Mailpit, when `auth.mailpitUrl` is set:
  - the link works once and fails the second time (P1 if not);
  - the new password works and the old one doesn't (P0 if the old one still works).
  - If `auth.mailpitUrl` isn't set, the step is added to `manual`.
- **Remember me:** save storage state, open a new context with it, check `/dashboard`. Run once with the box ticked and once without, compare with what's expected, and report a P2 on mismatch.
- **Logout:** after logout, `page.goBack()` must not show private content. Report P1 if it does.

**auth-matrix**
- For each role plus `anonymous`, and each route in the union of discovered routes, visit with that role's session.
- `actual = 'deny'` if the status is ≥ 400, or the final URL path equals `auth.pages.login`, or it matches `/login|signin|sign-in/`. Otherwise `allow`.
- `expected` comes from `config.access` glob patterns (`deny` wins over `allow`). It is `unspecified` when no rule matches.
- Expected `deny` but actual `allow`: P0, category `security`, verified, with a screenshot.
- Expected `allow` but actual `deny`: P1, category `functional`.
- `unspecified` rows are listed only in the data, with no finding.

- [ ] **Step 1: Write the failing tests:**
  - `/signup-bad` yields findings titled to include "confirm password", "show/hide", "autocomplete=off" and "outside a form". `/signup-good` yields none of those.
  - `/login-keyonly` yields the P1 autofill finding.
  - With no approval file, `data.skipped` contains `{module:'signup', reason:'not approved: create'}` and the fixture's user store is unchanged.
  - With create+edit approved, the reset flow through mock Mailpit passes and the signup is recorded in `created.jsonl`.
  - A module not in `config.auth.modules` (e.g. `otp`) produces no finding and appears nowhere in `tested`.
  - auth-matrix: `config.access = [{role:'user', allow:['/dashboard'], deny:['/admin']}]` gives exactly one P0 for `user × /admin`. `anonymous × /billing` is classified `deny` (Review Focus 2).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(qa): auth module flows, autofill check, role access matrix"`

---

### Task 8: `a11y` scan

**Files:**
- Create: `scripts/src/commands/a11y.ts`, `scripts/test/a11y.test.ts`
- Modify: fixture: `/wide` (a 1200px fixed-width div); `/tiny-buttons` (16×16 icon buttons with no label)

**Interfaces:**
- Consumes: `discover` results (routes for `anonymous` plus each role), `sessionFor`, `contrast-scan.js`, `config.viewports`.
- Produces: `results/a11y.json`, one finding per (rule, route, viewport). Severity mapping:

| Source | Severity |
|---|---|
| axe impact `critical` | P1 |
| axe impact `serious` | P2 |
| axe impact `moderate` / `minor` | P3 |
| Contrast failure | P2 |
| Horizontal overflow (`document.documentElement.scrollWidth > innerWidth + 1`) on a viewport ≤ 768 wide | P2 |
| Interactive target smaller than 24×24 CSS px on the mobile viewport | P3 |

  Items in `needsManualCheck` from the contrast scan become `verified: false` findings. Each finding has a screenshot in `evidence/`.
  - CLI: `a11y --run <id> [--routes /a,/b]`
- [ ] **Step 1: Write the failing tests:**
  - `/low-contrast` produces a P2 contrast finding with `computed.ratio` equal to `"1.48"`.
  - `/wide` produces an overflow finding on `mobile` only.
  - `/tiny-buttons` produces both an axe `button-name` finding and a target-size finding.
  - `/` (clean) produces zero findings.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** with `@axe-core/playwright` `AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa'])`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(qa): accessibility, contrast, overflow and target-size scan"`

---

### Task 9: `headers` scan (headers, cookies, CORS, mixed content)

**Files:**
- Create: `scripts/src/commands/headers.ts`, `scripts/test/headers.test.ts`
- Modify: fixture: on `/`, `Set-Cookie: sid=...; Path=/` (no HttpOnly, no SameSite); `/api/data` reflects `Origin` in `Access-Control-Allow-Origin` with `Allow-Credentials: true`. A second fixture mode, `secureHeaders=true`, sends all the recommended headers.

**Interfaces:**
- Consumes: discover routes (first 20), `runScan`.
- Produces: `results/headers.json`. The scan is read-only, so no approval is needed. Checks:

| Check | Finding |
|---|---|
| Missing `Content-Security-Policy` | P2 |
| Missing `X-Content-Type-Options: nosniff` | P3 |
| Missing `frame-ancestors` and `X-Frame-Options` | P2 |
| Missing `Referrer-Policy` | P3 |
| Missing `Strict-Transport-Security` (https only) | P2 |
| Cookie whose name matches `/sess|sid|token|auth/i` without HttpOnly | P1 |
| Cookie without `Secure` (https only) | P1 |
| Cookie without SameSite | P2 |
| CORS reflects `Origin: https://qa-evil.example` with credentials | P0 (security) |
| Mixed content (http subresource on an https page, seen via `requestfailed` or console) | P2 |

  Each finding lists the exact header or cookie in `evidence.requests`. Cookie values are redacted to `<redacted>`.
- [ ] **Step 1: Write the failing tests:**
  - The default fixture yields the CSP, nosniff and frame findings, the HttpOnly P1 for `sid`, and the CORS P0. No HSTS or Secure findings, because it's http.
  - `secureHeaders` mode yields no header findings.
  - No result file contains the raw cookie value.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(qa): security headers, cookie flags and CORS scan"`

---

### Task 10: `fuzz` (forms)

**Files:**
- Create: `scripts/src/commands/fuzz.ts`, `scripts/test/fuzz.test.ts`
- Modify: fixture: `/contact` POST echoes `message` unescaped (XSS) and returns 500 when `name.length > 255`; `/search?q=` is safe.

**Interfaces:**
- Consumes: discover forms, `payloads`, `XSS_MARKER`, `can`, `readApproval`, `recordCreated`, `testLabel`.
- Produces: `results/fuzz.json`.
  - **Gate:** requires `can(...,'fuzz')` and `can(...,'create')`; otherwise the scan is `status:'skipped'` with the reason.
  - **Forms skipped:**
    - forms on `auth.pages.*` (Task 7 owns those);
    - forms whose selector or route matches `config.forms.skip`;
    - any form containing a field matching `/card|cvc|cvv|iban|account.?number/i`. These are listed in `data.skippedForms` with reason `"payment field"`.
  - **Method:** for each field, submit with each payload category while the other fields are filled with valid values. Valid values come from the field type, with `testLabel` used in text fields.
  - **Findings:**
    - a `dialog` whose message contains `XSS_MARKER`: P0 security, steps include the payload;
    - an HTTP 5xx response to the submit: P1 functional;
    - an uncaught page error: P2;
    - empty required fields accepted (2xx and no validation message): P2.
  - **Robustness:** dialogs are always dismissed and `page.goto(route)` resets the page before each attempt.
  - **Time limit:** 15s per attempt, then the attempt is recorded as `blocked` in data.
- [ ] **Step 1: Write the failing tests:**
  - With no approval, the result is `status:'skipped'` and the fixture's contact store is empty.
  - With fuzz+create approved: one P0 XSS finding on `/contact` field `message`, one P1 for the 500 on `name` with `long`, zero findings on `/search`. After the dialog, the scan continues to the next field (Review Focus 4: the finding count for `/contact` covers fields after `message`).
  - A form with a `cardNumber` field appears in `skippedForms`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(qa): approval-gated form fuzzing with XSS attribution"`

---

### Task 11: `rls` (Supabase, read-only)

**Files:**
- Create: `scripts/src/commands/rls.ts`, `scripts/test/rls.test.ts`
- Modify: fixture mock PostgREST under `/rest/v1/`:
  - `GET /rest/v1/` returns an OpenAPI doc listing `profiles`, `orders` and `products`.
  - Anonymous requests can read `orders` (bug) and `products` (public).
  - Users A and B see identical `orders` rows (bug).
  - `profiles` returns only the caller's own row.

**Interfaces:**
- Consumes: `config.supabase`, `secrets[anonKeyEnv]`, and the users from roles with `auth: 'supabase-password'` (the first two become A and B).
- Produces: `results/rls.json`, with `data.tables: {table: string; anonRows: number; aRows: number; bRows: number; identicalAB: boolean}[]`.
  - **Skipped** with reason `"no supabase config"` when the config is absent.
  - **Anonymous can read rows of a table not in `publicTables`:** P0 security, verified.
  - **A and B get identical non-empty row sets on a table not in `publicTables`:** P1, `verified: false`, title "possible missing per-user RLS", with the fix hint "check RLS policy uses auth.uid()".
  - **Read-only:** issues only `GET` with `limit=20`. There are no write probes in Phase 1.
- [ ] **Step 1: Write the failing tests:**
  - P0 for anonymous `orders`.
  - Unverified P1 for `orders` identical between A and B.
  - Nothing for `products` (it's public) or `profiles`.
  - Skipped when there is no `supabase` config.
  - The anon key never appears in the result file.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(qa): read-only Supabase RLS probe"`

---

### Task 12: `perf` and `stack` checks

**Files:**
- Create: `scripts/src/commands/perf.ts`, `scripts/src/commands/stack.ts`, `scripts/test/perf-stack.test.ts`
- Modify: fixture: `/slow-api` waits 1500ms before responding; `/big.js` is 1.2MB; `/heavy` page loads both.

**Interfaces:**
- Consumes: discover `api` entries, routes, `config`.
- Produces:
  - `results/perf.json`:
    - **Lighthouse** (mobile preset; categories `performance`, `accessibility`, `best-practices`, `seo`) on `/` plus up to 4 more routes; scores are kept in `data.lighthouse[route]`.
    - **Score findings:** a category score below 50 is P2; below 80 is P3.
    - **Slow request:** an API request over 1000 ms is a P2 finding.
    - **Large response:** any response over 1,000,000 bytes is a P3 finding.
    - **Lighthouse failing to run** (no Chrome found) sets `data.lighthouse` to `null` and adds the warning, and the request checks still run.
  - `results/stack.json`:
    - **Shopify theme:** when the project has `layout/theme.liquid` and `shopify` is on PATH, run `shopify theme check --output json`. Each offense is a finding: `error` is P2, `warning` is P3. If `shopify` isn't installed, the scan is skipped with reason `"shopify CLI not installed"`.
    - **Next.js:** when the project has `next.config.*`, record `{framework:'nextjs'}` in data.
- [ ] **Step 1: Write the failing tests:**
  - perf on `/heavy` yields one P2 slow-request finding (`/slow-api`) and one P3 large-response finding (`/big.js`).
  - The Lighthouse run against the fixture returns a numeric performance score (test timeout 120s).
  - `stack` on a project with `layout/theme.liquid` and no `shopify` binary on PATH (the test overrides `PATH`) is skipped with that reason.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(qa): performance and stack-specific checks"`

---

### Task 13: Personas, scenarios, scenario results, regression replay

**Files:**
- Create: `scripts/src/lib/personas.ts`, `scripts/src/commands/personas.ts`, `scripts/src/commands/record-scenario.ts`, `scripts/src/commands/replay.ts`, `scripts/test/personas.test.ts`, `scripts/test/replay.test.ts`

**Interfaces:**
- Produces:
  - `Persona` (frontmatter of `.qa/personas/<slug>.md`): `{name: string; role: string; segment?: string; age_group?: string; tech_comfort?: string; behaviour?: string; device: 'mobile'|'desktop'; network: 'normal'|'slow-3g'; should_see: string[]; should_not_see: string[]; rationale: string; status: 'proposed'|'approved'}`. The body is free text.
  - `Scenario` (frontmatter of `.qa/scenarios/<slug>.md`): `{name: string; personas: string[]; goal: string; expected: string[]; status: 'proposed'|'approved'}`. The body holds plain-English steps.
  - `loadPersonas(projectDir: string): Promise<{approved: Persona[]; proposed: Persona[]; invalid: {file: string; error: string}[]}>`
  - `loadScenarios(projectDir: string): Promise<{runnable: Scenario[]; proposed: Scenario[]; blocked: {name: string; reason: string}[]}>`. A scenario is runnable only when its own status is approved and every persona it names is approved. Otherwise it goes in `blocked`, with reason `"persona <x> not approved"` or `"persona <x> not found"`.
  - `setStatus(projectDir: string, kind: 'persona'|'scenario', name: string, status: 'approved'|'proposed'): Promise<void>` rewrites only the `status` field.
  - CLI:
    - `personas --project <dir>` prints `{approved, proposed, invalid, scenarios: {runnable, proposed, blocked}}`.
    - `personas --approve persona:<name>` or `--approve scenario:<name>` approves one item.
    - `personas --role-check <role>` fails if the role is not in `config.roles`.
  - `record-scenario --run <id> --scenario <name> --persona <name> --status pass|fail|blocked [--findings <file.json>] [--notes <text>]` merges into `results/scenarios.json` (`data.grid: {scenario, persona, status, notes?}[]`, `findings` appended with `persona` set).
  - `replay --run <id>`:
    - If there are no `*.spec.ts` files in `.qa/tests/web`, the result is skipped with reason `"no saved tests"`.
    - Otherwise it runs `npx playwright test --config .qa/tests/web/playwright.config.ts --reporter=json`.
    - Each failed test becomes a P1 finding with category `regression`, `verified: true`, tags `['REGRESSION']`, the test title as the title, and the error message as `actual`.
- [ ] **Step 1: Write the failing tests:**
  - An approved scenario that names a proposed persona appears in `blocked` with the right reason.
  - `setStatus` keeps the body and other frontmatter byte-for-byte.
  - A persona file missing `rationale` appears in `invalid`.
  - The tool's source tree contains no persona or scenario files: `glob('scripts/**/personas/*.md')` returns nothing outside `test/`.
  - `record-scenario` twice for different personas yields a grid of 2 rows.
  - `replay` on a project with one passing and one failing spec against the fixture yields exactly one REGRESSION finding.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** with `gray-matter`. `setStatus` edits the frontmatter text with a line-anchored regex on `^status:` so the rest is untouched.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(qa): personas/scenarios with approval, scenario grid, regression replay"`

---

### Task 14: `report` with computed scorecard

**Files:**
- Create: `scripts/src/commands/report.ts`, `scripts/test/report.test.ts`
- Modify: `templates/qa-audit-report.md` (add the sections listed below, keep the defect format)

**Interfaces:**
- Consumes: `readResults`, `listCreated`, `readApproval`, `loadScenarios`, `Ctx`.
- Produces:
  - `computeScores(findings: Finding[]): Record<'security'|'accessibility'|'performance'|'ux'|'reliability'|'overall', number>`. Only `verified: true` findings count.
    - Category mapping: security ← `security`, `auth`; accessibility ← `a11y`; performance ← `performance`; ux ← `ui`, `ux`, `persona-content`; reliability ← `functional`, `regression`.
    - Each score = `max(0, 100 - 25·P0 - 10·P1 - 4·P2 - 1·P3) / 10`, rounded to 1 decimal.
    - `overall` = the mean of the five, rounded to 1 decimal.
  - `buildReport(ctx: Ctx): Promise<string>`, which writes `runDir/report.md` and prints its path. Sections in order:
    1. Production banner, only when env is production: `> ⚠️ Run against PRODUCTION (<host>). Approved: <categories>.`
    2. Summary table: counts by severity, plus the scorecard.
    3. Persona × scenario grid, if `scenarios.json` exists.
    4. Auth modules: tested, skipped with reasons, and "needs a manual check".
    5. Defect log. Verified findings sorted P0→P3, using the template's defect block, numbered `DEFECT-001…`.
    6. "Unverified: needs a check": every `verified: false` finding, with what would confirm it.
    7. Scans skipped or errored, with reasons.
    8. Test data created and not deleted: from `listCreated`, where `deleted` is false.
- [ ] **Step 1: Write the failing tests:**

```ts
test('score formula', () => {
  const f = (severity, category, verified = true) => ({ ...baseFinding, severity, category, verified });
  const s = computeScores([f('P0','security'), f('P2','a11y'), f('P2','a11y'), f('P1','security', false)]);
  expect(s.security).toBe(7.5);
  expect(s.accessibility).toBe(9.2);
  expect(s.performance).toBe(10);
  expect(s.overall).toBe(9.3);
});
```

  Plus:
  - The report for a seeded run dir contains the sections in the order listed, `DEFECT-001` is the P0, unverified findings don't appear in the defect log, and the production banner appears only for a production ctx.
  - Leftover created items are listed.
  - No value from `secrets` appears anywhere in `report.md`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(qa): report builder with computed scorecard"`

---

### Task 15: `SKILL.md` orchestrator, references, install

**Files:**
- Modify: `SKILL.md` (rewrite; keep the existing methodology content as the exploratory-testing guidance), `README.md` (install and usage)
- Create: `references/auth-and-session-checks.md`, `references/persona-guide.md`, `references/stack-notes/supabase.md`, `references/stack-notes/clerk.md`, `references/stack-notes/nextjs.md`, `references/stack-notes/shopify.md`, `install.sh`, `scripts/test/skill-docs.test.ts`

**Interfaces:**
- Consumes: every CLI command above.
- Produces:
  - **Frontmatter:** `name: qa`, with a description that names the triggers: "QA, test, audit, check my build, bug report, regression, accessibility, login/signup testing, personas, scenarios".
  - **`install.sh`:**
    - symlinks the repo to `~/.claude/skills/qa`, refusing if a non-symlink already exists there;
    - runs `npm install` in `scripts/`;
    - runs `npx playwright install chromium`;
    - prints the `/qa` usage.
  - **`SKILL.md` sections**, each naming the exact `npx tsx <skill dir>/scripts/src/cli.ts ...` command:
    1. **Commands.** Maps `/qa`, `/qa auth`, `/qa a11y`, `/qa security` (Phase 1 runs headers, auth-matrix and rls), `/qa checkout`, `/qa personas`, `/qa scenarios`, `/qa scenario <name>` and `/qa persona <name>` to the steps they run.
    2. **Run sequence.** Steps 0–7 from the spec, in order, including step 5 (code pass): for every verified defect, read the code behind it and fill `suggestedFix` with the file:line and the concrete change.
    3. **Asking before changing data.**
       - After discover, write the change plan in chat, grouped by area and by create / edit / delete, plus fuzz and security.
       - Wait for my answer. Run `approve` with exactly the categories I said yes to.
       - On production, ask a second, separate question naming the host before passing `--production-host`.
       - Re-ask if anything outside the plan is needed.
       - Never run `approve` without my answer in this conversation.
       - At the end, list what was created, ask before deleting, delete only items with the `qa-test-` label, and run `cleanup --mark-deleted`.
    4. **Auth.**
       - Run `auth-detect`, show me the module list with evidence, then `auth-detect --confirm` with what I approve.
       - Only confirmed modules are tested.
       - The exploratory checks come from `references/auth-and-session-checks.md`.
    5. **Personas and scenarios.**
       - Follow `references/persona-guide.md`: derive personas from the project's content and code, cover the dimensions (role, audience segment, age and life stage, tech comfort and behaviour, device and conditions), and record `should_see` / `should_not_see` and a `rationale` citing the page, category or code.
       - Write the files with `status: proposed`, show them as a short list, and approve only what I approve.
       - Never edit approved files without asking.
       - Propose additions when new roles, categories or flows appear.
       - Personas are fictional, never real customers.
    6. **Running a scenario.**
       - Use the persona's session (`sessionFor` with its role) and viewport, on slow-3g when the persona says so.
       - Follow the goal; check `expected`, `should_see` and `should_not_see`.
       - Record with `record-scenario`. Wrong content for the persona is a `persona-content` finding.
    7. **Exploratory edge cases.** Refresh mid-flow, back/forward, double-submit, expired session, two tabs. This keeps the existing Phase 3 content of the old `SKILL.md`.
    8. **Saving flows.**
       - Write `.qa/tests/web/<flow>.spec.ts` with `getByRole` / `getByLabel` locators and no `waitForTimeout`.
       - Credentials come from `process.env`, loaded from `.qa/.env`.
       - Run the spec once and keep it only if it passes.
    9. **Evidence rule.** A defect goes in the log only when reproduced, with evidence. Otherwise record it as `verified: false`.
    10. **Report.** Run `report`, then summarise the top findings in chat with the report path.
  - Existing guardrails (the old Phase 0) are merged into section 3.
- [ ] **Step 1: Write the failing test** `skill-docs.test.ts`:
  - Every command registered in `cli.ts` is mentioned in `SKILL.md`.
  - Every relative link in `SKILL.md` and `references/**/*.md` resolves to an existing file.
  - The frontmatter `name` is `qa`.
  - `SKILL.md` contains no `waitForTimeout(` example outside a "never" sentence.
  - `install.sh` is executable.
- [ ] **Step 2: Run** `npx vitest run test/skill-docs.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write** the docs and `install.sh`.
- [ ] **Step 4: Run** the full suite: `npx vitest run`. Expected: all PASS.
- [ ] **Step 5: End-to-end smoke test.**
  - Run `./install.sh`. Start the fixture server (`npx tsx test/fixtures/server.ts --port 4555`), then in a temp project run `init --base-url http://127.0.0.1:4555`, `new-run`, `discover`, `a11y`, `headers` and `report`.
  - Expected: `report.md` exists, lists the contrast and header findings, and shows "Scans skipped" for fuzz (not approved).
- [ ] **Step 6: Commit** `git commit -m "feat(qa): /qa orchestrator skill, references and installer"`
