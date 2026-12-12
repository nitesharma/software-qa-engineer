# Software QA Audit Report Template

# QA Audit Report: [Application / System Name]

- **Date**: YYYY-MM-DD
- **Target URL / Environment**: https://...
- **Scope**: [e.g. Auth, Checkout, Settings, Full Regression]
- **Auditor**: Senior QA Engineer / SDET
- **Overall Verdict**: [PASS / PASS WITH CAVEATS / BLOCKED]

---

## Executive Summary

| Total Scenarios Tested | Passed | P0 Blockers | P1 Critical | P2 Major | P3 Minor |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 0 | 0 | 0 | 0 | 0 | 0 |

### Key Findings
- High-level summary of the overall software stability, UI polish, and backend resilience.

### Scorecard (out of 10, verified findings only)

Each score is `max(0, 100 - 25·P0 - 10·P1 - 4·P2 - 1·P3) / 10`. Overall is the mean of the five.

| Security | Accessibility | Performance | UX | Reliability | Overall |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 10 | 10 | 10 | 10 | 10 | **10** |

> On a production run, a banner goes above the summary:
> `> ⚠️ Run against PRODUCTION (<host>). Approved: <categories>.`

---

## Persona × Scenario Grid

| Scenario | Persona | Status | Notes |
| :--- | :--- | :--- | :--- |
| [Scenario name] | [Persona name] | PASS / FAIL / BLOCKED | |

---

## Auth Modules
- **Tested**: [modules the app has and that ran]
- **Skipped** [module]: [reason, e.g. not approved: create]
- **Needs a manual check**: [e.g. real password-manager save/fill]

---

## Test Execution Matrix

| Flow / Feature | Viewport | Persona | Status | Notes / Defects |
| :--- | :--- | :--- | :--- | :--- |
| User Login | 390x844 (Mobile) | Standard User | PASS | Clean validation |
| Checkout Form | 1280x800 (Desktop)| Guest | FAIL | DEFECT-001 (Double-click duplicate order) |
| Profile Upload | 1280x800 (Desktop)| Admin | FAIL | DEFECT-002 (500 error on large PNG) |

---

## Defect Log

### [DEFECT-001] [P0] Rapid double-click on "Place Order" creates duplicate transactions
- **Severity**: P0 Blocker
- **Category**: Functional / Workflow Idempotency
- **Environment**: Desktop Chrome 1280x800, Staging Checkout (payment provider test mode)
- **Impact**: Customers get billed twice and duplicate inventory orders are placed.

#### Description
When a user rapidly clicks "Place Order" twice before the network request resolves, two distinct orders are created in the database and the customer's credit card is charged twice.

#### Pre-conditions
- User has items in cart and is at `/checkout`
- Payment provider test card entered (never a real card)

#### Steps to Reproduce
1. Navigate to `/checkout`
2. Fill valid shipping and payment details
3. Rapidly double-click "Place Order" within 200ms

#### Expected Behavior
Button disables immediately on first click with a loading spinner. Backend rejects duplicate submission via an idempotency key.

#### Actual Behavior
Both requests fire simultaneously; backend processes two independent orders; the test card is charged twice (in production this would double-bill real customers).

#### Technical Evidence
- **Network**: Two `POST /api/orders` calls returned `201 Created` with distinct order IDs `#1042` and `#1043`.
- **Payload**: `{"cart_id": "abc-123", "amount": 49.99}`
- **Console**: No client errors.
- **Screenshot**: `MEDIA:/path/to/screenshot.png`

#### Suggested Fix
Implement frontend button debouncing/disable state on first click, and enforce backend idempotency key in `X-Idempotency-Key` header.

---

### [DEFECT-002] [P2] Competing primary buttons and low contrast on modal confirmation
- **Severity**: P2 Major
- **Category**: Visual Design / Button Hierarchy & Contrast
- **Environment**: Mobile 390x844 & Desktop 1280x800, Route: `/settings/team`
- **Impact**: Confusing visual hierarchy causes users to accidentally click "Delete Team" instead of "Save".

#### Description
In the Team Settings dialog, both "Save Changes" and "Delete Team" are styled as identical full-bleed primary buttons. Furthermore, the button text `#71717a` on `#27272a` has a contrast ratio of only 3.08:1 (fails WCAG AA 4.5:1 for normal-size text).

#### Pre-conditions
- User logged in with Admin role at `/settings/team`

#### Steps to Reproduce
1. Go to `/settings/team`
2. Click "Team Preferences"
3. Observe the dialog footer action buttons

#### Expected Behavior
"Save Changes" should be the single Primary button. "Delete Team" should be styled as Destructive (red outline/subtle) with an explicit confirmation step. Text contrast must be at least 4.5:1.

#### Actual Behavior
Both actions use identical filled styling. Users cannot discern primary vs destructive actions at a glance.

#### Technical Evidence
- **Element Selector**: `.modal-actions > button.btn-delete`
- **Computed Contrast Ratio**: `3.08 : 1` (FAIL; minimum 4.5:1 needed)
- **Computed Styles**: `background-color: rgb(39, 39, 42); color: rgb(113, 113, 122);`
- **Screenshot**: `MEDIA:/path/to/screenshots/btn_hierarchy_defect.png`

#### Suggested Fix
Change "Delete Team" to variant `destructive-outline` (`border: 1px solid #f87171; color: #f87171;`, 5.38:1 on `#27272a`) behind a confirmation dialog, and style "Save Changes" as the single primary button with `#ffffff` on `#2563eb` (ratio 5.17:1).

---

## Unverified: needs a check
- **[P1] [Title]** (`/route`): what was seen
  - To confirm: [steps]; expected: [expected]

---

## Scans Skipped or Errored
- **[scan]**: skipped: [reason]

---

## Test Data Created and Not Deleted

| Kind | Label | Locator | Via |
| :--- | :--- | :--- | :--- |
| account | qa-test-<runId> | user:qa-test-<runId>@example.test | ui |

---

## Recommendations & Next Steps
1. Immediate hotfixes required for P0/P1 issues.
2. Regression verification checklist for the dev team.
