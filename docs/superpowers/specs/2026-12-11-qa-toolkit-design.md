# QA Toolkit: Design

Status: draft for approval · 2026-12-11

## Intent

One tool to QA **my own builds** before I hand them over or ship them: websites, landing pages, SaaS apps, admin panels, ERPs, and native mobile apps. It must cover UI/UX, forms and inputs, multi-step workflows, login and sessions, backend/API, and security.

The three prompts I used before (Senior QA Analyst, App Security Engineer, Ultimate Code Review) are checklists that tell an AI to *imagine* bugs. They produce long, speculative lists. This tool must instead **run the app and prove each bug**, with evidence (screenshot, network request, DB row, console error), and it must **remember** what it tested so the next run catches regressions.

Because these are my own builds, the tool can use everything an outside tester can't: the source code, a local or staging instance, seeded test accounts, and the database.

## Goals

- `/qa` inside Claude Code runs a full audit of a project I'm working in and writes one report.
- Every reported defect is reproduced and carries evidence. Things it suspects but couldn't prove go in a separate "unverified, needs a check" list, never in the defect log.
- Deterministic checks (same input → same answer) run as scripts, not as AI judgement.
- Each flow it explores is saved as a replayable test (Playwright for web, Maestro for mobile). The next `/qa` replays the saved suite first and reports regressions.
- Works across my usual stacks: React/Vite, Next.js, Supabase, Clerk, Shopify themes; native apps in React Native, Flutter, or Swift/Kotlin.

## Non-goals

- Not a product for other people (no auth, billing, hosted dashboard). It may become one later; nothing here should block that, but nothing is built for it.
- Not a pen-testing tool for third-party sites.
- Not load testing (thousands of concurrent users). Performance is limited to Lighthouse, bundle size, slow requests, and obvious N+1 queries.
- Not a replacement for unit tests in the project itself.

## Anti-goals (would be a failure even if it "works")

- A report padded with theoretical issues that aren't real.
- Creating, editing or deleting any data without my permission, on any environment; touching data the tool didn't create on production; real payment cards; emails/SMS to real people.
- A score that looks authoritative but isn't backed by findings (scores are derived from defect counts, never invented).
- Generated tests that are flaky (fixed sleeps, brittle XPath selectors).

## Constraints

- Runs on my Mac (macOS 13, Node 24). Android: `adb` is installed. **iOS is deferred:** only Xcode Command Line Tools are installed (no iOS Simulator), and I've chosen not to install Xcode now. Phase 3 targets Android first; iOS is added later by installing Xcode, with no design change, since Maestro flows run on both.
- Any create, edit or delete needs my approval first, on every environment (see "Permission before changing data"). Production needs a second confirmation and is limited to records the tool creates itself.
- Payments only in the provider's test mode with published test cards.
- Test accounts come from the project's seed files or are created by the tool and recorded in `.qa/config.json`, never typed into chat.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| A | Skill only (instructions + checklists; Claude improvises with existing browser/mobile/Supabase tools) | Fastest to build; results vary run to run; no memory, no regressions. |
| **B** | **Skill + bundled scripts + saved test suite** | **Chosen.** Dependable results and a growing regression suite; ~2–3× the work of A. |
| C | Custom MCP server exposing QA tools | Most polished and tool-agnostic, but the biggest build and duplicates browser/mobile control that already exists. Not worth it for a single user. |

## Architecture

```
software-qa-engineer/                 (this repo; installed as a Claude Code skill)
├── SKILL.md                          orchestrator: phases, when to run which script, report rules
├── references/                       checklists and domain knowledge (existing + new)
│   ├── ...existing files
│   ├── auth-and-session-checks.md
│   ├── security-checklist.md         (merged from the AppSec + code-review prompts)
│   └── stack-notes/{supabase,clerk,nextjs,shopify}.md
├── templates/qa-audit-report.md
├── scripts/                          Node/TypeScript, run with `npx tsx scripts/<name>.ts`
│   ├── package.json                  playwright, @axe-core/playwright, lighthouse, zod
│   ├── discover.ts                   crawl app → routes, forms, links, API calls seen
│   ├── a11y-scan.ts                  axe-core + contrast script per route × viewport
│   ├── headers-cookies.ts            security headers, cookie flags, CORS, mixed content
│   ├── form-fuzz.ts                  boundary/fuzz payloads into each discovered form
│   ├── auth-detect.ts                find which login/sign-up/reset/OTP/social modules the app has
│   ├── auth-flows.ts                 sign-up, login, reset, confirm-password, show/hide, autofill, remember-me checks
│   ├── auth-matrix.ts                each role × each route/API → expected vs actual access
│   ├── supabase-rls.ts               query each table as anon/user A/user B via the API
│   ├── perf.ts                       Lighthouse + slow/large network requests
│   └── report.ts                     merge JSON results → report.md
└── docs/
```

In the **target project** the tool creates:

```
.qa/
├── config.json      base URL, environment (local|staging), roles + test accounts, Supabase URL/anon key, mobile app id
├── personas/*.md    one file per type of user (role, account, device, behaviour)
├── scenarios/*.md   plain-English scenarios: persona + goal + what should be true at the end
├── tests/web/       generated Playwright specs (one per flow), committed by me if I want
├── tests/mobile/    generated Maestro flows (Phase 3)
└── runs/<timestamp>/report.md, results/*.json, evidence/ (screenshots, HAR, console logs)
```

`.qa/runs/` is git-ignored; `.qa/tests/` and `.qa/config.json` (without secrets: passwords live in `.qa/.env`, git-ignored) can be committed.

## How a `/qa` run works

0. **Setup.** Read `.qa/config.json` (create it on first run by asking for the base URL and reading seed files for test accounts). Classify the host as local, dev/staging, or production; production is stated at the top of the report.
1. **Regression replay.** Run `.qa/tests/` first. Failures become defects tagged `REGRESSION`.
2. **Discover.** `discover.ts` crawls as each role; `auth-detect.ts` finds the auth modules; Claude also reads the routes/pages/API handlers in the source to find what the crawler can't reach.
2b. **Ask before changing data.** Show the change plan and wait for approval (see below). Without approval, everything after this point runs read-only.
3. **Deterministic scans.** a11y + contrast, headers/cookies, perf, form fuzzing, auth flows, auth matrix, Supabase RLS (if Supabase is detected). Each writes JSON.
4. **Scenarios and exploratory testing.** Claude runs the saved scenarios as their personas, then drives the browser through each key workflow (sign-up, login, password reset, main create/edit/delete flows, checkout) across mobile and desktop viewports, trying the edge cases from the references: refresh mid-flow, back/forward, double-submit, expired session, two tabs.
5. **Code pass.** Claude reads the code behind each failing or suspicious area to find the root cause and a concrete fix (this is where the three old prompts' checklists live). Phase 2 expands this into a full security/code review.
6. **Save flows.** Every workflow that was explored and works becomes a Playwright spec in `.qa/tests/web/` (role-based locators, no fixed sleeps).
7. **Report.** `report.ts` merges results; Claude writes the narrative. Defects follow the existing P0–P3 template with evidence; unverified suspicions are listed separately with what would confirm them. A scorecard (security, UX, accessibility, performance, reliability) is computed from defect counts and severities using a fixed formula in `report.ts`.

`/qa` takes an optional focus (`/qa auth`, `/qa checkout`, `/qa security`, `/qa a11y`, `/qa personas`, `/qa scenarios`, `/qa scenario <name>`, `/qa persona <name>`) that runs only the matching steps.

## Login, sign-up and password modules

**Test only what the app has.** Before testing auth, the tool works out which login methods and modules this app actually offers, from the code (auth provider config, routes, form components) and from the UI. Possible modules: email + password, sign-up, forgot/reset password, OTP or phone login, magic link, Google/social login, SSO, remember me, logout, email verification. It writes what it found to `.qa/config.json` under `auth.modules` and shows me the list on the first run so I can correct it. Modules the app doesn't have are skipped and never reported as bugs. For example, if a project (like Munshi) only offers one login method, only that method is tested.

For each module that exists, it checks that it **works** end to end, not just that the page loads:

- **Sign-up:** a new account is created and can log in; required fields, email format and password rules are enforced; an already-registered email is rejected with a clear message; email verification (if enabled) actually gates access.
- **Login:** correct credentials log in and land on the right page for that role; wrong password and unknown email both fail with a message that doesn't reveal which one was wrong; logout ends the session (back button doesn't show private pages).
- **Forgot / reset password:** the reset request works; the reset link or code works once and expires; the new password works and the old one no longer does.
- **Confirm password field:** sign-up and reset forms have a second "confirm password" field; mismatched values are blocked with a clear message; matching values pass. A missing confirm field is reported.
- **Show / hide password:** each password field has a toggle; it switches the field between hidden and visible text, is reachable by keyboard, has an accessible label, and the visibility resets after submit.
- **Saved logins / autofill:** the browser and password managers can save and fill credentials. Checked by: fields are inside a real `<form>`; correct `autocomplete` values (`username` or `email`, `current-password` on login, `new-password` on sign-up and reset); no `autocomplete="off"` on password fields; and login still works when the fields are filled the way autofill does (value set without typing), which catches apps that only react to key presses. Limit: a real password manager's save prompt can't be automated, so the report says this part was checked by structure, not by an actual saved password.
- **Remember me / session:** if offered, the session survives closing and reopening the browser; if not ticked, it doesn't.
- **OTP / magic link / social:** the tool can read codes and links from a local mail catcher (Mailpit, Inbucket, Supabase's local inbox) or a test phone number; if it can't reach one, it tests up to the point of sending and lists the rest as "needs a manual check". Social login is tested only to the provider redirect unless a provider test account is configured.

## Permission before changing data

The tool **asks before it creates, edits or deletes anything**, on every environment: local, dev, staging and production.

- At the start of a run, after discovery, it shows a **change plan**: which records it will create, which it will edit, and which it will delete, grouped by area (e.g. "create 3 test invoices, edit 1 test customer, delete the records it created"). I approve all, approve some categories, or say read-only.
- If it later needs something outside the approved plan, it stops and asks again.
- **Production** gets a second, separate confirmation naming the host, and these extra rules: it only edits or deletes records it created itself in that run (marked with a `qa-test-<run id>` prefix), it never touches real users' data, fuzzing and security probes are off unless I approve them separately, and payment flows stop before the final charge.
- Everything it creates is tagged with the run id and deleted at the end of the run (after asking); anything it couldn't delete is listed in the report.
- Never, on any environment: real payment cards, or emails/SMS to real people.

## Personas and scenarios

I can test each app as the different kinds of people who actually use it. **Nothing is hardcoded:** no built-in list of personas or scenarios ships with the tool. For each project, the AI works out who the users are from what that project is, proposes personas and scenarios, and I review them before anything runs.

**How the AI builds personas for a project.** It reads the project (site copy, product catalogue and categories, navigation, sign-up fields, roles and permissions in the code, pricing, any README or brief) and decides who realistically uses it. The skill gives it dimensions to consider, not answers:

- **Role / account type:** admin, manager, staff, customer, guest, vendor… (from the roles in the code).
- **Audience segment:** the kinds of customers this business serves, taken from its content. For example, on the Moe Puppy site that might be a dog parent and a cat parent, a first-time pet parent vs an experienced one, someone buying a gift. On an ERP it might be an accountant vs a warehouse manager. The AI derives these per project; they are not stored in the tool.
- **Age and life stage:** e.g. a young buyer on a phone vs an older customer who needs bigger text and clearer steps, when that's relevant to the audience.
- **Tech comfort and behaviour:** first-time and unsure, in a hurry, careless with input, power user, someone trying to see what they shouldn't.
- **Device and conditions:** phone or desktop, slow network, screen reader or keyboard only.

Each persona file (`.qa/personas/*.md`) says who they are, which test account they use, their device, what they're trying to achieve, and **what they should see that differs from other personas**. For example, a cat parent should see cat products and cat-relevant recommendations, not dog food, and the checkout should offer what that segment needs. The AI writes down why it chose each persona (which page, category or code it based it on).

**Scenarios** (`.qa/scenarios/*.md`) are also proposed by the AI per project, in plain English: who (a persona), what they're trying to do, and what should be true at the end, including what they should and shouldn't be shown along the way. Example the AI might propose for Moe Puppy: "A first-time cat parent on a phone browses for food, adds a kitten food and a toy, checks out with a coupon. They are only shown cat products in recommendations; the order appears in the admin panel with the discounted total."

**I review before anything runs.** On the first run (and whenever I ask), the tool shows the proposed personas and scenarios as a short list. I can approve, edit, delete, or ask for more. Only approved ones are saved and run. When the AI notices the app has changed a lot (new roles, new product categories, new flows), it proposes additions and asks again; it never silently changes approved ones.

**Running them:** `/qa personas` proposes or refreshes personas and scenarios for review; `/qa scenarios` runs all approved scenarios; `/qa scenario <name>` runs one; `/qa persona <name>` runs every scenario for that persona. Scenarios can span roles (a customer places an order, then the admin sees and fulfils it). They run on web now, and on Android once Phase 3 lands.

**Results:** a persona × scenario grid (pass, fail, blocked) at the top of the report, then defects as usual, including "wrong content for this persona" defects (e.g. dog products recommended to a cat parent). Each passing scenario is saved as a test so it replays on later runs.

**Access checks:** for every persona, the tool also checks what they *can't* do: pages, buttons and API calls that should be hidden or refused for that role. These results feed the same grid.

Personas are fictional test users. They never use real customers' names or data.

## Phases

1. **Web core** (build first): everything above, including auth modules, the permission step, and personas/scenarios, except the full security/code review and mobile. Usable on its own.
2. **Security and code review**: `security-checklist.md` (OWASP Top 10 + CWE mapping, merged from the AppSec and code-review prompts), checks for IDOR, CSRF, open redirects, file upload, rate limiting on login, JWT/session handling, secrets in client bundles, dependency audit (`npm audit`), and an AI-generated-code smell list. Each finding needs a working request that demonstrates it, or it goes in the unverified list.
3. **Native mobile**: Maestro on the Android emulator now; iOS Simulator later, once Xcode is installed (deferred by choice). Same loop: discover screens, explore flows, save `.qa/tests/mobile/*.yaml`, replay on next run. Mobile-specific checks: rotation, backgrounding, offline, deep links, permission prompts, keyboard covering inputs, small screens, dynamic type.

## Decided

- Approach B. Runs inside Claude Code as a skill, triggered by `/qa`.
- Evolves the existing `software-qa-engineer` repo rather than starting a new one.
- Native mobile is in scope, via Maestro, as Phase 3. Android first; iOS deferred (no Xcode install for now).
- Built in order web → security/code review → mobile; each phase usable on its own.
- Auth testing checks that sign-up, login and forgot password actually work, including confirm-password fields, show/hide toggles and saved logins, and only for the modules each app actually has.
- The tool asks before any create/edit/delete, on dev and production alike.
- Testing by personas and plain-English scenarios is part of Phase 1. Personas cover role (admin, user…), audience segment (e.g. dog parent vs cat parent), age and life stage, tech comfort, and device. None are hardcoded: the AI derives them per project from what that project is, and I review and approve them before they run.

## My calls (correct any of these)

- Scripts in TypeScript on Node, run with `tsx`: Playwright, axe-core, and Lighthouse are all Node-native.
- Config and results live in `.qa/` inside the target project repo, so the tests travel with the code and can be handed over to clients (passwords stay in git-ignored `.qa/.env`).
- Generated web tests are plain Playwright specs, so they also run with `npx playwright test` without the skill.
- Scores are computed, not judged by the AI.
- The change plan is approved once per run, by category; anything outside it is asked again.
- Personas and scenarios are plain-English Markdown files I can edit, not code.
- OTP and magic-link codes are read from a local mail catcher when one exists; otherwise those steps go to "needs a manual check".
- The existing P0–P3 severity scale stays; the old prompts' Critical/High/Medium/Low maps onto it 1:1.
- Installed once, globally, at `~/.claude/skills/software-qa-engineer` (symlinked to this repo), so `/qa` works in every project.
- If nothing answers at the base URL, `/qa` starts the project's dev script from `package.json` (`dev`, else `start`) and stops it at the end. It never starts or deploys anything remote.
- Login per auth provider: Clerk via its official testing tokens (`@clerk/testing`); Supabase Auth via the password grant for seeded users; anything else via the UI login form. Sessions are saved per role as Playwright storage state and reused across scripts.
- Shopify themes: base URL is the dev-store preview; the storefront password goes in `.qa/.env`. `shopify theme check` runs as one of the deterministic scans.

## Left to the builder

- Exact crawl limits, timeouts, and the scoring formula's weights.
- How `discover.ts` logs in as each role (UI login vs injecting a session) per auth provider.
- Internal JSON schema for script results (zod-validated).
- Which Lighthouse categories run by default.
