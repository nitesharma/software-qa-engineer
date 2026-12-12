---
name: qa
description: "Use when the user wants QA on their own build: test, audit, check my build, bug report, regression, accessibility, login/signup testing, personas, scenarios, security headers, forms, performance. Runs as /qa (optionally /qa auth, /qa a11y, /qa security, /qa checkout, /qa personas, /qa scenarios, /qa scenario <name>, /qa persona <name>)."
---

# /qa: test your own build end to end

`/qa` tests a web app, SaaS, admin panel, ERP or landing page that **the user builds and owns**. Deterministic scans (accessibility, contrast, headers, forms, auth, access matrix, Supabase RLS, performance) run as a bundled CLI and write JSON; you drive the exploratory testing, personas and scenarios in the browser, read the code behind each defect, and write the report.

Every command below runs from the project being tested. `$QA` is shorthand for the full command; write it out each time (shell variables don't carry between tool calls, and zsh won't split a `QA="npx tsx …"` variable into words):

```bash
npx tsx ~/.claude/skills/qa/scripts/src/cli.ts <command> --project . --run <runId> [flags]
```

Each command prints one JSON line. Results go to `.qa/runs/<runId>/results/<scan>.json`, evidence to `.qa/runs/<runId>/evidence/`.

## Bundled Resources (load when the step needs them)

| File | Load it when |
| :--- | :--- |
| [`references/auth-and-session-checks.md`](references/auth-and-session-checks.md) | Step 4 auth: the exploratory login, sign-up, reset and session checks the scans can't automate. |
| [`references/persona-guide.md`](references/persona-guide.md) | `/qa personas`: how to derive personas and scenarios from the project, with the file formats. |
| [`references/ui-contrast-and-design-system-audit.md`](references/ui-contrast-and-design-system-audit.md) | UI review: WCAG thresholds, the contrast script and the button-hierarchy matrix. |
| [`references/boundary-fuzzing-payloads.md`](references/boundary-fuzzing-payloads.md) | Exploratory form testing beyond what `fuzz` sends. |
| [`references/automation-awesomeness-rules.md`](references/automation-awesomeness-rules.md) | Writing saved Playwright specs (step 6). |
| [`references/stack-notes/supabase.md`](references/stack-notes/supabase.md), [`clerk.md`](references/stack-notes/clerk.md), [`nextjs.md`](references/stack-notes/nextjs.md), [`shopify.md`](references/stack-notes/shopify.md) | When the project uses that stack. |
| [`templates/qa-audit-report.md`](templates/qa-audit-report.md) | The report layout (`report` fills it). |

---

## 1. Commands

| You type | What runs |
| :--- | :--- |
| `/qa` | The full run sequence (section 2), steps 0–7. |
| `/qa auth` | Steps 0, 2, 2b, then `auth-detect`, `auth-flows`, `auth-matrix`, the auth exploratory checks, step 7. |
| `/qa a11y` | Steps 0, 2, then `a11y`, step 7. |
| `/qa security` | Steps 0, 2, 2b, then `headers`, `auth-matrix`, `rls` (Phase 1 security), step 7. |
| `/qa checkout` | Steps 0, 2, 2b, then the checkout flow explored by hand (test mode only, stop before the final charge on production), `fuzz` limited to checkout forms, step 7. |
| `/qa personas` | Propose or refresh personas and scenarios for review (section 5). Runs nothing else. |
| `/qa scenarios` | Steps 0, 2b, then every runnable scenario (section 6), step 7. |
| `/qa scenario <name>` | Steps 0, 2b, then that scenario for each of its personas, step 7. |
| `/qa persona <name>` | Steps 0, 2b, then every runnable scenario that names that persona, step 7. |

The CLI commands: `init`, `serve`, `new-run`, `replay`, `discover`, `auth-detect`, `approve`, `a11y`, `headers`, `fuzz`, `auth-flows`, `auth-matrix`, `rls`, `perf`, `stack`, `personas`, `record-scenario`, `report`, `cleanup`.

## 2. Run sequence

0. **Setup.** If `.qa/config.json` is missing, ask for the base URL, then run `$QA init --project . --base-url <url>`. Read the project's seed or fixture files for test accounts, put their credentials in `.qa/.env` (git-ignored; never print them), and set each role's `home` to a private page that role can open (for example `/dashboard`). If the app runs locally, start it with `$QA serve --project .`. Then `$QA new-run --project .` and keep the printed run id. Say which environment the run is on (local, staging or production) in your first message.
1. **Regression replay.** `$QA replay --project . --run <id>`. Failures become `REGRESSION` defects.
2. **Discover.** `$QA discover --project . --run <id>` (read-only crawl as every role), then `$QA auth-detect --project . --run <id>` (see section 4). Also read the routes, pages and API handlers in the source to find what the crawler can't reach.
2b. **Ask before changing data** (section 3). Without approval, everything after this runs read-only.
3. **Deterministic scans**, each with `--project . --run <id>`: `$QA a11y`, `$QA headers`, `$QA perf`, `$QA stack`, `$QA fuzz` (needs fuzz + create approval), `$QA auth-flows`, `$QA auth-matrix`, `$QA rls` (only when `supabase` is configured).
4. **Scenarios and exploratory testing.** Run the runnable scenarios (section 6), then drive the browser through each key workflow (sign-up, login, reset, the main create/edit/delete flows, checkout) at mobile and desktop widths, using the edge cases in section 7.
5. **Code pass.** For every verified defect, read the code behind it, find the root cause, and fill `suggestedFix` with the `file:line` and the concrete change.
6. **Save flows** (section 8).
7. **Report** (section 10), then cleanup (section 3).

## 3. Asking before changing data

These rules hold on every environment: local, dev, staging and production.

- Only test systems the user owns or builds. Never probe third-party sites.
- After discover, write the **change plan** in chat, grouped by area and by **create / edit / delete**, plus **fuzz** (form fuzzing) and **security** (security probes). For example: "create: 1 throwaway sign-up account, contact-form submissions labelled `qa-test-<runId>`; edit: reset that account's password; delete: only what this run created; fuzz: the 3 forms on /contact, /search, /newsletter."
- Wait for the user's answer. Then run `$QA approve --project . --run <id>` with exactly the categories they said yes to, for example `--create --edit --fuzz`. Never run `approve` without their answer in this conversation, and never widen it on your own.
- **Production** needs a second, separate question naming the host ("This is production: shop.example.com. Approve these changes there too?"). Only after a yes, add `--production-host shop.example.com`. On production, only records this run created (labelled `qa-test-<runId>`) may be edited or deleted, real users' data is never touched, fuzz and security stay off unless approved separately, and payment flows stop before the final charge.
- If you later need anything outside the approved plan, stop and ask again.
- Never, on any environment: real payment cards (provider test mode and published test cards only), or emails/SMS to real people. Never log in as a real customer; use test accounts. If an access-control bypass succeeds, stop at proof (status and response shape).
- At the end, list what was created (`$QA cleanup --project . --run <id>` prints the list), ask before deleting, delete only items with the `qa-test-` label, and mark each one with `$QA cleanup --project . --run <id> --mark-deleted <locator>`. Anything left is listed in the report.

## 4. Auth

- Run `$QA auth-detect --project . --run <id>` and show the user the module list with its evidence (email + password, sign-up, forgot/reset, OTP, magic link, social, SSO, remember me, logout, email verification).
- Record what the user confirms with `$QA auth-detect --project . --run <id> --confirm <module,module,...>`. Only confirmed modules are tested; modules the app doesn't have are never reported as bugs (an app with one login method gets only that method tested).
- `$QA auth-flows --project . --run <id>` then checks that each confirmed module works end to end (sign-up needs create approval, reset needs edit), the confirm-password field, show/hide, autofill structure, remember me and logout. `$QA auth-matrix --project . --run <id>` checks each role's access to each route.
- The exploratory checks that can't be automated come from [`references/auth-and-session-checks.md`](references/auth-and-session-checks.md). Anything the tool lists under "needs a manual check" is yours to try by hand or to list in the report.

## 5. Personas and scenarios

- Follow [`references/persona-guide.md`](references/persona-guide.md). Derive personas from **this** project's content and code: cover role, audience segment, age and life stage, tech comfort and behaviour, and device and conditions. Record `should_see` / `should_not_see` and a `rationale` citing the page, category or code it came from. Nothing is hardcoded in this skill; every project gets its own.
- Write each one to `.qa/personas/<slug>.md` and `.qa/scenarios/<slug>.md` with `status: proposed`, show them as a short list, and approve only what the user approves: `$QA personas --project . --approve persona:<name>` or `--approve scenario:<name>`. `$QA personas --project .` shows what is approved, proposed, invalid and blocked; `$QA personas --project . --role-check <role>` confirms a role exists in the config.
- Never edit approved files without asking. When new roles, categories or flows appear, propose additions.
- Personas are fictional test users, never real customers.

## 6. Running a scenario

- Use the persona's role session and viewport (390×844 for mobile, 1280×800 for desktop), on a slow 3G profile when the persona says `network: slow-3g`.
- Follow the scenario's goal step by step. Check each `expected` item, and the persona's `should_see` and `should_not_see`.
- Record each outcome: `$QA record-scenario --project . --run <id> --scenario <name> --persona <name> --status pass|fail|blocked [--findings <file.json>] [--notes <text>]`. Wrong content for the persona (dog food shown to a cat parent) is a `persona-content` finding.

## 7. Exploratory edge cases

On each key workflow, at both widths: refresh mid-flow, back and forward, double-submit, an expired session, two tabs at once, and the boundary inputs from [`references/boundary-fuzzing-payloads.md`](references/boundary-fuzzing-payloads.md). The detailed method is in the appendix below (UX, state machine and workflow testing).

## 8. Saving flows

- Every workflow that was explored and works becomes `.qa/tests/web/<flow>.spec.ts`, using `getByRole` / `getByLabel` locators. Never use `waitForTimeout(` or any fixed sleep; wait on the state you need.
- Credentials come from `process.env`, loaded from `.qa/.env`. The base URL comes from `process.env.QA_BASE_URL` (set by `replay`), through `.qa/tests/web/playwright.config.ts`.
- A flow that creates, edits or deletes anything gets `@changes-data` in its test title. `replay` runs at the start of every later run, before you ask for approval, so it skips those tests unless create, edit and delete are all approved; run them after the approval step if needed.
- Run the spec once and keep it only if it passes.

## 9. Evidence rule

A defect goes in the log only when you reproduced it and have evidence (screenshot, request and status, console message or computed value). Anything you suspect but couldn't reproduce is recorded with `verified: false` and goes in the "Unverified: needs a check" list, with what would confirm it.

## 10. Report

Run `$QA report --project . --run <id>`. It writes `.qa/runs/<id>/report.md` with the production banner (when relevant), the summary and scorecard, the persona × scenario grid, the auth modules, the defect log, the unverified list, skipped scans and leftover test data. Then summarise the top findings in chat with the report path.

---

# Appendix: exploratory testing guidance

## The 4 Pillars of Real QA

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                        FULL-SPECTRUM SDET & QA PROTOCOL                                │
├───────────────────┬───────────────────┬───────────────────┬────────────────────────────┤
│ 1. UI & Design QA │ 2. UX & Workflows │ 3. API & Backend  │ 4. Automation & Reliability│
├───────────────────┼───────────────────┼───────────────────┼────────────────────────────┤
│ • Responsive grid │ • State machines  │ • HTTP status/rest│ • Test Pyramid discipline  │
│ • Component states│ • BVA fuzzing     │ • Schemas/types   │ • Zero arbitrary sleeps    │
│ • Font & contrast │ • Refresh/history │ • Idempotency     │ • Convergence waiting      │
│ • Overflow/clip   │ • Concurrency/race│ • Side-effects    │ • Resilient locators       │
│ • A11y & ARIA     │ • RBAC / IDOR     │ • Atomicity       │ • 5-Whys root cause triage │
└───────────────────┴───────────────────┴───────────────────┴────────────────────────────┘
```

---


## Execution Methodology

### Phase 1: Test Matrix & Scope Definition
Before touching any tool, map out the test matrix:
1. **Target Endpoints / Routes / Screens**: What surfaces are in scope?
2. **User Personas / Roles**: Guest/unauthenticated, standard user, admin, privileged tenant.
3. **Viewport Matrix**:
   - Mobile: 375×667 (iPhone SE) or 390×844 (iPhone 14)
   - Tablet: 768×1024 (iPad)
   - Standard Desktop: 1280×800
   - Large Desktop: 1920×1080
4. **Key Workflows**: Happy path, alternative paths, error paths, and cancellation paths.

### Phase 2: UI, Visual Contrast & Design System Hierarchy Audit
Examine the interface against professional design standards and WCAG accessibility:
- **Text-to-Background Contrast & Legibility**:
  - **Luminance Contrast Ratios**: Enforce WCAG 2.1 AA standards:
    - Normal body text (< 18pt / 24px): Minimum **4.5:1** contrast ratio.
    - Large text (≥ 18pt / 24px, or ≥ 14pt / 18.66px bold): Minimum **3.0:1** contrast ratio.
    - Disabled controls are exempt from WCAG 1.4.3; report illegible disabled text as a usability issue, not a WCAG failure.
    - Interactive controls, borders, and UI icons: Minimum **3.0:1** against adjacent background.
  - **Low-Contrast Anti-Patterns to Flag**:
    - Dark text on dark background (e.g. `#333333` or `#555555` on `#121212` or `#1e1e1e`).
    - Light text on light background (e.g. `#cccccc` or `#94a3b8` on `#ffffff` or `#f8fafc`).
    - Low-contrast placeholder text inside input fields that cannot be read.
    - Text over hero images, gradients, or translucent cards without adequate backdrop scrim/overlay.
    - Inverted contrast failures on hover/active states (e.g. hover turning text transparent or identical to background).
  - Run the contrast scanning script in [`references/ui-contrast-and-design-system-audit.md`](references/ui-contrast-and-design-system-audit.md) via `browser_evaluate` (or your browser tool's JS evaluation). Don't hand-compute from a single element's `backgroundColor`: transparent backgrounds must be composited up the ancestor chain.
- **Button Semantics & Design System Action Hierarchy**:
  - **Single Primary Action Rule**: Exactly **ONE** primary filled/accent call-to-action per visual focus area (modal, card, form, header). Flag screens with multiple competing primary buttons (creates decision paralysis) or screens missing a primary action.
  - **Secondary vs Primary Differentiation**:
    - Primary: Filled brand/accent color for the main progression step (e.g., "Save Changes", "Confirm Order", "Continue").
    - Secondary: Outlined (`border`) or neutral background for non-destructive alternative actions (e.g., "Cancel", "Back", "Save as Draft").
    - Tertiary / Ghost: Borderless/text-only for utility actions (e.g., "Learn More", "Skip", icon triggers).
  - **Destructive Action Safety**:
    - Destructive actions (e.g., "Delete Account", "Remove Item", "Revoke Access") must use dedicated danger styling (red/destructive palette) and must never look like standard neutral primary buttons.
    - Destructive actions must require explicit confirmation (modal/popover) and must not be styled as accidental quick clicks.
  - **Semantic Color Consistency**:
    - Red = Destructive / Error.
    - Green = Success / Positive confirmation.
    - Amber/Yellow = Warning / Caution.
    - Blue/Brand Accent = Primary progression.
    - Flag semantic misuse (e.g. using green for "Delete", red for "Save", or subdued gray for a vital primary checkout CTA).
- **Component State Completeness**: Check every element in all 8 states:
  `Default` → `Hover` → `Active` → `Focus (visible ring)` → `Disabled` → `Loading/Skeleton` → `Empty State` → `Error State`.
- **Layout, Alignment & Overflow**:
  - Test with extreme string lengths (1 character, 50 characters, 300 characters without spaces). Check for text clipping, container blowouts, or missing ellipsis (`...`).
  - Check modal and dropdown z-index stacking (do dropdowns render behind tables or sticky headers?).
- **Responsive Breakpoints**:
  - Change viewport dimensions (e.g. `browser_resize(width=375, height=844)` in Playwright or browser tools).
  - Verify hamburger menus, touch targets (minimum 44×44px), sticky bars, and absence of horizontal scrollbars.

### Phase 3: UX, State Machine & Workflow Testing
- **Boundary Value Analysis (BVA) & Fuzzing** (full payload list: [`references/boundary-fuzzing-payloads.md`](references/boundary-fuzzing-payloads.md); security probes only within the approved plan, section 3):
  - Strings: Empty `""`, whitespace `"   "`, unicode/emojis (`👨‍👩‍👧‍👦`), RTL languages, XSS probes (`<script>alert(1)</script>`), SQL syntax (`' OR '1'='1`).
  - Numbers: `0`, `-1`, max integer (`2147483647`), extreme decimals (`0.00001`), invalid formats (`1e10`, `abc`).
  - Dates: Leap years, past dates where future required, timezone offsets.
- **Workflow State Persistence**:
  - What happens when the user presses **F5 / Refresh** in the middle of a multi-step form? (Does state persist or fail gracefully?)
  - What happens when using browser **Back** and **Forward** buttons? Does the app enter a broken state?
  - What happens on tab duplication or session resumption?
- **Concurrency & Idempotency**:
  - Double-click primary submission buttons rapidly (e.g. "Pay Now", "Create Order"; payment flows in test mode only). Does it trigger duplicate transactions or create orphan records?
  - Verify optimistic updates: if network fails or returns 500, does the UI revert cleanly or remain in a false-success state?

### Phase 4: API, Backend & Network Validation
Monitor network calls using Playwright MCP (`browser_network_requests`, `browser_network_request`) or network inspection:
- **HTTP Status Codes**:
  - Resource creation: `201 Created` (not generic `200 OK`).
  - No content: `204 No Content`.
  - Bad client input: `400 Bad Request` or `422 Unprocessable Entity` with field-level error details.
  - Auth failures: `401 Unauthorized` (missing/invalid token) vs `403 Forbidden` (valid token, insufficient role).
  - Server errors: Zero unhandled `500 Internal Server Error`s.
- **Schema & Payload Hygiene**:
  - Verify responses don't leak internal stack traces, DB credentials, or sensitive PII.
  - Verify types: numbers shouldn't arrive as strings, null vs undefined should follow the API contract.
- **Database Consistency**:
  - Ensure operations are atomic: a failed multi-step action must roll back and leave no orphaned rows in related tables.

### Phase 5: RBAC & Permission Boundary Check
Only within the approved plan (section 3), using test accounts you control.
- Attempt to access admin routes directly by URL as an unauthenticated or standard user.
- Test for **Insecure Direct Object Reference (IDOR)**: replace resource IDs in requests (e.g., `/api/documents/1001` → `/api/documents/1002`) to ensure tenant isolation.

---

## SDET & Automation Engineering Rules (from *Automation Awesomeness*)

Adhere to the core principles from Joe Colantonio's *Automation Awesomeness*:

### 1. Invert the "Ice Cream Cone" (Test Pyramid Discipline)
- **Anti-Pattern**: Having thousands of fragile, slow UI E2E tests and zero API or unit tests.
- **Rule**: Push all boundary value checks, format validations, and business logic permutations down to Unit and API/contract tests. UI tests should be lean, deterministic, and reserved strictly for end-to-end critical user journeys.

### 2. Flakiness Elimination & Convergence (No Arbitrary Sleeps)
- **Anti-Pattern**: Using `time.sleep(5)` or fixed arbitrary delays hoping the page will load.
- **Rule**: **Zero arbitrary sleeps.** Always use explicit convergence waits: poll on DOM state (`waitForSelector`), network idle (`waitForResponse`), or specific state transitions with clear timeouts. If an element takes variable time, sync on its specific trigger, never a blind delay.

### 3. Treat Test Code as Production Code
- Tests must be engineered with the same rigor as production code: clean abstractions, modular actions, and readable assertions.
- Use resilient locators: prioritize accessible roles and labels (`getByRole`, `getByLabel`, `data-testid`). Never rely on auto-generated, fragile DOM paths (e.g. `/html/body/div[3]/div[1]/span`).

### 4. Shift-Left Requirements & Design Interrogation
- QA begins before code is written: inspect requirements and design specs for missing states. Ask:
  - *Are we building the right product?*
  - *Are we building the product right?*
  - What happens on empty states? Network failure? Expired sessions? Zero results?

### 5. The "5 Whys" Root-Cause Investigation
- Never log a superficial symptom (e.g., "submit button didn't work").
- Dig down into the technical cause: Was it an uncaught client-side JS exception? A 422 API response? A CORS failure? A database constraint violation? An unhandled race condition? Log the exact technical root cause.

### 6. Test Isolation & Idempotence
- Every automated test must set up its own state and clean up after itself. Never create cross-test dependencies where Test B relies on data left behind by Test A.

---

## Defect Severity Classification

Every issue must be assigned a clear Priority and Severity:

| Severity | Definition | Example |
| :--- | :--- | :--- |
| **P0 - Blocker** | Core functionality completely broken; data loss; security vulnerability; crash. No workaround. | Checkout button fails to fire; unauthenticated user accesses admin dashboard; double-charge on payment. |
| **P1 - Critical** | Major feature impaired; high impact on primary flow. Difficult workaround. | Search filter returns incorrect results; form cannot be submitted on iOS Safari; user session drops on page refresh. |
| **P2 - Major** | Secondary feature broken; visual defect severely impacting readability or brand trust. | Dropdown menu clipped behind table; modal cannot be closed via Escape key; validation message misleading. |
| **P3 - Minor** | Cosmetic defects, minor typography or spacing issues, minor layout shifts. | Text misaligned by 4px; typo in placeholder; missing focus ring on secondary link. |

---

## Defect Reporting Format & Deliverables

Every audit MUST produce an exhaustive, structured Defect Log, written using the full report structure in [`templates/qa-audit-report.md`](templates/qa-audit-report.md). Never output vague or summarized bullet points; every finding must include exact reproduction steps, technical evidence, and a remediation fix:

```markdown
### [DEFECT-001] [P2] Insufficient text contrast on dark card subtitle (2.17:1 vs 4.5:1 required)
- **Severity**: P2 Major (Accessibility / Visual Design)
- **Category**: Visual Contrast / A11y
- **Environment**: URL: `/dashboard/billing`, Viewport: 1280x800, Theme: Dark Mode
- **Impact**: Subtitle text is illegible for low-vision users and fails WCAG AA compliance.

#### Description
The invoice billing subtitle uses `#4a5568` (slate gray) text over a `#1a202c` (dark charcoal) card background. The calculated contrast ratio is only 2.17:1, well below the required 4.5:1 threshold.

#### Pre-conditions
- User navigated to `/dashboard/billing`
- Dark mode enabled

#### Steps to Reproduce
1. Navigate to `/dashboard/billing`
2. Scroll to the "Recent Invoices" card
3. Inspect the subtitle element: `<p class="invoice-subtitle">`

#### Expected Behavior
Subtitle text should have at least 4.5:1 contrast against `#1a202c`, using `#cbd5e1` (light slate) or lighter.

#### Actual Behavior
Text color is `#4a5568`, blending into the dark background and rendering nearly invisible.

#### Technical Evidence
- **Element Selector**: `.billing-card > .invoice-subtitle`
- **Computed Color**: `rgb(74, 85, 104)` (`#4a5568`)
- **Computed Background**: `rgb(26, 32, 44)` (`#1a202c`)
- **Measured Contrast Ratio**: `2.17 : 1` (WCAG AA FAIL; minimum 4.5:1 needed)
- **Screenshot / Evidence**: `MEDIA:/path/to/screenshots/defect_001_contrast.png`

#### Suggested Fix
Update the CSS text color from `#4a5568` to `#cbd5e1` (Tailwind `slate-300`), achieving a 10.99:1 contrast ratio.
```

---

## Tools & Automation Integration

- **Playwright MCP**: Use for deep browser automation (`browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`, `browser_network_requests`, `browser_network_request`, `browser_resize`, `browser_take_screenshot`).
- **Browser-Use / CDP**: For live DOM inspections, evaluating JS expressions, and viewport adjustments.
- **Terminal Test Runners**: Run `pytest`, `jest`, `npm test`, or `playwright test` for automated regression suites.
