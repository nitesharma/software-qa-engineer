---
name: software-qa-engineer
description: "Use when testing software designs, UI, UX, APIs, and logic."
version: 1.0.0
author: Hermes Agent
license: MIT
platforms: [linux, macos, windows]
metadata:
  hermes:
    tags: [qa, testing, sdet, ui-ux, api, workflows, playwright, verification]
    related_skills: [dogfood, systematic-debugging, test-driven-development]
---

# Software QA Engineer: Full-Spectrum Software Quality Assurance

## Overview

This skill establishes a comprehensive, end-to-end Quality Assurance and SDET protocol for testing any software system—web applications, mobile frontends, APIs, backends, and multi-step workflows.

Unlike superficial sanity checkers that simply verify a page loads without crashing, a real QA Engineer stress-tests state machines, responsive breakpoints, visual design fidelity, boundary values, role-based access controls, and network contracts.

---

## When to Use This Skill

- Performing pre-release regression audits on any application or feature.
- Auditing UI/UX design fidelity across multiple screen viewports (mobile, tablet, desktop).
- Validating complex multi-step user workflows (onboarding, checkout, forms, wizards).
- Testing backend APIs for schema validation, status codes, idempotency, and database side-effects.
- Fuzzing input boundaries with malicious, special, or edge-case characters.
- Generating structured, reproducible bug reports with evidence (HAR, console logs, screenshots).

---

## Bundled Resources (load when the phase needs them)

| File | Load it when |
| :--- | :--- |
| [`references/ui-contrast-and-design-system-audit.md`](references/ui-contrast-and-design-system-audit.md) | Phase 2: it holds the in-browser contrast scanning script, WCAG thresholds, and the button-hierarchy matrix. Run the script rather than eyeballing contrast. |
| [`references/boundary-fuzzing-payloads.md`](references/boundary-fuzzing-payloads.md) | Phase 3: the full boundary-value and fuzzing payload list for strings, numbers, and dates. |
| [`references/automation-awesomeness-rules.md`](references/automation-awesomeness-rules.md) | Writing or reviewing automated tests: synchronization, locator, and test-architecture rules. |
| [`templates/qa-audit-report.md`](templates/qa-audit-report.md) | Writing the final deliverable: copy this structure for every audit report. |

---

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

### Phase 0: Authorization & Environment Guardrails (mandatory)
Confirm these before running any test. If any answer is unknown, ask the user before proceeding.
1. **Authorized scope**: Only test systems the user owns or has explicit permission to test. Security probes (XSS/SQLi payloads, IDOR, RBAC bypass attempts) against third-party sites without authorization are off-limits.
2. **Non-production first**: Run destructive, high-volume, fuzzing, and security tests against local, staging, or test environments. Against production, limit yourself to read-only checks (visual, contrast, responsive, navigation) unless the user explicitly authorizes more.
3. **No real money or real data**: Use the payment provider's test mode and published test cards only. Never enter real card numbers or real credentials, and never trigger real charges, emails, or SMS to real people. Double-submit and idempotency tests on payment flows run only in test mode.
4. **Test accounts only**: Use dedicated test users and tenants for RBAC/IDOR checks; never access or modify another real user's data. If an IDOR succeeds, stop at proof (status code and response shape) and don't read further into that data.
5. **Clean up**: Delete or flag the records your tests created.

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
- **Boundary Value Analysis (BVA) & Fuzzing** (full payload list: [`references/boundary-fuzzing-payloads.md`](references/boundary-fuzzing-payloads.md); security probes only within Phase 0 scope):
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
Only within the authorized scope from Phase 0, using test accounts you control.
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
