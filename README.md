# Software QA Engineer: Full-Spectrum Testing & SDET Protocol

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Format: Agent Skill](https://img.shields.io/badge/Format-Agent%20Skill%20Spec-green.svg)](SKILL.md)

A rigorous, full-spectrum Quality Assurance and SDET protocol designed for AI agents (Hermes, Claude Code, Cursor, OpenCode, Codex) and human engineering teams.

Unlike superficial sanity checkers that only verify whether a URL loads without crashing, **Software QA Engineer** systematically stress-tests:
1. **UI & Visual Design:** Text/background contrast (WCAG AA/AAA), responsive breakpoints (mobile to desktop), component state completeness, and design-system button hierarchy.
2. **UX & State Machine Workflows:** Edge-case boundary value fuzzing, page refresh persistence, back/forward cache stability, and double-action idempotency.
3. **Backend & API Integrity:** HTTP status code validation (201 vs 204 vs 422 vs 500), payload schema typing, database transaction atomicity, and cascading consistency.
4. **Security & Authorization:** Role-based access control (RBAC), Insecure Direct Object References (IDOR), and auth token expiration.
5. **Actionable Defect Deliverables:** Exhaustive bug reports with exact reproduction steps, measured contrast ratios, computed CSS styles, and network payloads.

---

## Architecture & Core Philosophy

Built on proven SDET principles distilled from Joe Colantonio's *Automation Awesomeness*, Simon Stewart (creator of Selenium WebDriver), and Angie Jones:

* **Invert the "Ice Cream Cone":** Enforce the Test Pyramid. Push boundary values and logic permutations down to unit and API contract tests. Keep E2E UI automation lean and deterministic.
* **Zero Arbitrary Sleeps:** Strict ban on `sleep(N)`. All synchronization relies on explicit convergence polling on state or network events.
* **Treat Test Code as Production Code:** Use resilient semantic locators (`getByRole`, accessible labels, `data-testid`). Prohibit brittle XPath hierarchy.
* **The "5 Whys" Root Cause Analysis:** Never log vague symptoms. Isolate issues down to client exceptions, network error payloads, CORS headers, or database constraint failures.

---

## Repository Structure

```
.
├── SKILL.md                                        # Master Agent Skill specification
├── README.md                                       # Documentation & multi-tool usage guide
├── LICENSE                                         # MIT License
├── references/
│   ├── automation-awesomeness-rules.md             # SDET & synchronization rules
│   ├── boundary-fuzzing-payloads.md                # Boundary value analysis & fuzzing strings
│   └── ui-contrast-and-design-system-audit.md      # WCAG contrast scripts & button hierarchy
└── templates/
    └── qa-audit-report.md                          # Standard defect log template (P0-P3)
```

---

## How to Use Across Different AI Tools & Platforms

### 1. Hermes Agent
Clone or copy into your active profile's skills directory:
```bash
git clone https://github.com/nitesharma/software-qa-engineer.git ~/.hermes/skills/software-qa-engineer
```
Or directly invoke in any conversation:
> *"Run a full QA audit on https://myapp.com focusing on mobile responsiveness, text contrast, and form boundary fuzzing."*

### 2. Claude Code (Anthropic CLI)
Place into your global or project skills directory:
```bash
# Global
mkdir -p ~/.claude/skills/
git clone https://github.com/nitesharma/software-qa-engineer.git ~/.claude/skills/software-qa-engineer

# Project-level
mkdir -p .claude/skills/
git clone https://github.com/nitesharma/software-qa-engineer.git .claude/skills/software-qa-engineer
```

### 3. Cursor / Windsurf / GitHub Copilot
Add to your project's `.cursorrules`, `.windsurfrules`, or `.github/copilot-instructions.md`:
```markdown
When asked to test, audit, or verify software, follow the protocol in SKILL.md:
- Only test systems you are authorized to test; run fuzzing, security, and payment tests in staging/test mode, never against production with real data or real cards.
- Audit UI contrast against WCAG AA (4.5:1 body, 3:1 large).
- Enforce button hierarchy (single primary CTA, secondary vs destructive).
- Test state persistence across refresh and back/forward navigation.
- Validate API response status codes and schema types.
- Provide all defects in the structured format with exact reproduction steps.
```

### 4. Custom GPTs / Claude Projects / System Prompts
Copy the contents of `SKILL.md` directly into your Custom GPT's "Instructions" or Claude Project's "Project Knowledge".

---

## Defect Severity Matrix

| Severity | Definition | Example |
| :--- | :--- | :--- |
| **P0 - Blocker** | Core functionality broken; data loss; security flaw; crash. No workaround. | Double-click places duplicate orders; unauthenticated user accesses admin route. |
| **P1 - Critical** | Major feature impaired; high impact on primary flow. Hard workaround. | Search filter returns wrong results; checkout form fails on mobile Safari. |
| **P2 - Major** | Secondary feature broken; visual defect severely impacting readability or trust. | Dark text on dark card background (2.1:1 contrast); modal clips behind table header. |
| **P3 - Minor** | Cosmetic defect; minor spacing/typography issue; layout shift. | Label misaligned by 4px; typo in placeholder; missing focus outline on link. |

---

## License

MIT License. Free to use, adapt, and distribute for personal and commercial software testing.
