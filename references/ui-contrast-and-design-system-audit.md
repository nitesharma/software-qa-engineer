# UI Contrast & Design System Hierarchy Audit Guide

This guide details exact verification techniques for text contrast, button hierarchy, and design system consistency.

---

## 1. Automated Text Contrast & Legibility Verification

### WCAG 2.2 Contrast Standards (1.4.3 / 1.4.6 / 1.4.11)
- **Standard Body Text** (< 18pt / 24px normal font): Minimum **4.5:1** (AA) / **7:1** (AAA).
- **Large Text** (≥ 18pt / 24px, or ≥ 14pt / 18.66px bold): Minimum **3.0:1** (AA) / **4.5:1** (AAA).
- **UI Components & Icons**: Minimum **3.0:1** against adjacent background.

### In-Browser Contrast Calculation Script
The script scans for contrast failures. It:
- checks every visible element that directly contains text (not just a fixed list of tags);
- converts any CSS colour format (`rgb`, `oklch`, `color()`, named colours) to sRGB;
- composites semi-transparent backgrounds and text colours up the ancestor chain, ending on the white page canvas;
- applies the large-text threshold (3:1) for text ≥ 24px, or ≥ 18.66px when bold (font-weight ≥ 700);
- marks text over background images or gradients as `needsManualCheck` instead of guessing a ratio;
- skips disabled controls, which WCAG 1.4.3 exempts (report them as a usability issue, not a contrast failure).

The script lives in one place: `scripts/src/browser/contrast-scan.js`. It is a single expression that returns `{failures, totalFailures, needsManualCheck}`. Run it with `page.evaluate(fs.readFileSync('scripts/src/browser/contrast-scan.js', 'utf8'))`, or paste the file into the DevTools console.

Limits: the script cannot see text drawn in images, canvas or SVG `<text>` fills; it does not check placeholder colour separately from the field value (inspect `::placeholder` manually); and it does not model `mix-blend-mode`, filters or overlapping positioned elements that are not ancestors. Confirm any borderline result (within ±0.2 of the threshold) with a colour picker on a screenshot.

### High-Risk Contrast Traps
1. **Dark-on-Dark Traps**: Slate gray `#475569` on dark theme `#0f172a` (ratio ~2.4:1 FAIL).
2. **Light-on-Light Traps**: Pale silver `#cbd5e1` on white `#ffffff` (ratio ~1.5:1 FAIL).
3. **Muted Text / Disclaimers**: Small terms of service or timestamp text styled in overly faded colors.
4. **Disabled Inputs & Buttons**: Exempt from WCAG 1.4.3, but text faded to complete illegibility is still a usability defect (report as UX, not a WCAG failure).
5. **Form Field Placeholders**: Gray text in inputs that doesn't meet minimum contrast.

---

## 2. Button Hierarchy & Color Semantics Audit

### The Button Hierarchy Matrix

| Variant | Visual Style | Purpose | Rules & Constraints |
| :--- | :--- | :--- | :--- |
| **Primary** | Solid brand/accent fill, high contrast text | Main progression action (e.g. "Save", "Submit", "Pay", "Next") | **Max 1 per visual section/modal.** Never have competing primary buttons side by side. |
| **Secondary** | Outlined or subtle background fill | Supporting actions (e.g. "Cancel", "Back", "Export") | Must visually yield to the primary button. |
| **Tertiary / Ghost** | No border, text-only or subtle icon | Utility, minor actions (e.g. "Learn More", "Skip") | Used for minimal visual footprint. |
| **Destructive** | Red/crimson fill or red outline/text | Irreversible actions (e.g. "Delete", "Revoke", "Cancel Account") | **Never** use primary brand color for destructive actions. Always require confirmation dialog. |

### Red-Flag Button Issues to Check & Report
1. **Competing Primary Buttons**: Two filled primary buttons (e.g. "Submit" and "Reset" both filled in solid blue).
2. **Destructive Styled as Primary**: "Delete Account" styled with the regular primary brand color without confirmation.
3. **Semantic Inversion**: Using green for cancel/delete, or red for a positive action.
4. **Hover Color Collisions**: A button whose text and background turn the exact same color on `:hover` or `:active`.
5. **Ghost / Fake Buttons**: Clickable cards or actions that have zero affordance (no hover state, no pointer cursor, no outline).
6. **Disabled Button Traps**: A button is disabled with no tooltip or feedback explaining *why* it is disabled (e.g. "Please fill all required fields").
