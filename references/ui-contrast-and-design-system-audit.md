# UI Contrast & Design System Hierarchy Audit Guide

This guide details exact verification techniques for text contrast, button hierarchy, and design system consistency.

---

## 1. Automated Text Contrast & Legibility Verification

### WCAG 2.2 Contrast Standards (1.4.3 / 1.4.6 / 1.4.11)
- **Standard Body Text** (< 18pt / 24px normal font): Minimum **4.5:1** (AA) / **7:1** (AAA).
- **Large Text** (≥ 18pt / 24px, or ≥ 14pt / 18.66px bold): Minimum **3.0:1** (AA) / **4.5:1** (AAA).
- **UI Components & Icons**: Minimum **3.0:1** against adjacent background.

### In-Browser Contrast Calculation Script
Run this script via Playwright `browser_evaluate` (or any tool that evaluates JS in the page) to scan for contrast failures. It:
- checks every visible element that directly contains text (not just a fixed list of tags);
- converts any CSS colour format (`rgb`, `oklch`, `color()`, named colours) to sRGB;
- composites semi-transparent backgrounds and text colours up the ancestor chain, ending on the white page canvas;
- applies the large-text threshold (3:1) for text ≥ 24px, or ≥ 18.66px when bold (font-weight ≥ 700);
- marks text over background images or gradients as `needsManualCheck` instead of guessing a ratio;
- skips disabled controls, which WCAG 1.4.3 exempts (report them as a usability issue, not a contrast failure).

```javascript
(() => {
  const LIMIT = 100; // raise for large pages

  // Normalise any CSS colour string to [r, g, b, a] (0-255, alpha 0-1) via canvas.
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  function toRGBA(str) {
    if (!str || str === 'transparent') return [0, 0, 0, 0];
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000';
    ctx.fillStyle = str;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  }

  // Alpha-composite colour `top` over opaque colour `bottom`.
  function blend(top, bottom) {
    const a = top[3];
    return [0, 1, 2].map(i => Math.round(top[i] * a + bottom[i] * (1 - a))).concat(1);
  }

  function luminance([r, g, b]) {
    const lin = v => {
      v /= 255;
      return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  function contrast(c1, c2) {
    const [hi, lo] = [luminance(c1), luminance(c2)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  }

  // Effective background behind `el`: composite every ancestor layer down to the white canvas.
  function effectiveBackground(el) {
    const layers = [];
    let hasImage = false;
    for (let node = el; node; node = node.parentElement) {
      const cs = getComputedStyle(node);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') hasImage = true;
      const bg = toRGBA(cs.backgroundColor);
      if (bg[3] > 0) layers.push(bg);
      if (bg[3] >= 1) break; // opaque layer: nothing below is visible
    }
    let color = [255, 255, 255, 1]; // default page canvas
    for (let i = layers.length - 1; i >= 0; i--) color = blend(layers[i], color);
    return { color, hasImage };
  }

  function hasOwnText(el) {
    return [...el.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
  }

  function isVisible(el) {
    if (el.checkVisibility) return el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0';
  }

  const failures = [];
  const manual = [];

  for (const el of document.body.querySelectorAll('*')) {
    if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(el.tagName)) continue;
    const isField = el.matches('input, textarea, select');
    if (!isField && !hasOwnText(el)) continue;
    if (!isVisible(el)) continue;
    if (el.matches(':disabled, [aria-disabled="true"]')) continue;

    const cs = getComputedStyle(el);
    const { color: bg, hasImage } = effectiveBackground(el);
    const fg = blend(toRGBA(cs.color), bg);
    const ratio = contrast(fg, bg);

    const size = parseFloat(cs.fontSize);
    const bold = parseInt(cs.fontWeight, 10) >= 700;
    const large = size >= 24 || (bold && size >= 18.66);
    const required = large ? 3 : 4.5;

    const text = (isField ? (el.value || el.placeholder || '') : el.textContent).trim().slice(0, 60);
    const entry = {
      tag: el.tagName.toLowerCase(),
      text,
      ratio: +ratio.toFixed(2),
      required,
      large,
      fontSize: cs.fontSize,
      fontWeight: cs.fontWeight,
      color: `rgb(${fg.slice(0, 3).join(', ')})`,
      background: `rgb(${bg.slice(0, 3).join(', ')})`,
      selector: el.id ? `#${el.id}` : el.getAttribute('class') ? `${el.tagName.toLowerCase()}.${el.getAttribute('class').trim().split(/\s+/).join('.')}` : el.tagName.toLowerCase(),
    };

    if (hasImage) manual.push(entry);           // image/gradient behind text: verify visually
    else if (ratio < required) failures.push(entry);
  }

  failures.sort((a, b) => a.ratio - b.ratio);
  return {
    failures: failures.slice(0, LIMIT),
    totalFailures: failures.length,
    needsManualCheck: manual.slice(0, LIMIT),
  };
})();
```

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
