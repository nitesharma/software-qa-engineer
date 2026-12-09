# UI Contrast & Design System Hierarchy Audit Guide

This guide details exact verification techniques for text contrast, button hierarchy, and design system consistency.

---

## 1. Automated Text Contrast & Legibility Verification

### WCAG 2.1 Contrast Standards
- **Standard Body Text** (< 18pt / 24px normal font): Minimum **4.5:1** (AA) / **7:1** (AAA).
- **Large Text** (≥ 18pt / 24px or ≥ 14pt / 18.5px bold): Minimum **3.0:1** (AA) / **4.5:1** (AAA).
- **UI Components & Icons**: Minimum **3.0:1** against adjacent background.

### In-Browser Contrast Calculation Script
Run this script via Playwright `browser_evaluate` or Browser-Use to scan elements for contrast failures:

```javascript
(() => {
  function getLuminance(r, g, b) {
    const a = [r, g, b].map(v => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return a[0] * 0.2126 + a[1] * 0.7152 + a[2] * 0.0722;
  }

  function parseRGB(colorStr) {
    const m = colorStr.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    return m ? [parseInt(m[1]), parseInt(m[2]), parseInt(m[3])] : null;
  }

  function contrastRatio(rgb1, rgb2) {
    const lum1 = getLuminance(...rgb1);
    const lum2 = getLuminance(...rgb2);
    const brightest = Math.max(lum1, lum2);
    const darkest = Math.min(lum1, lum2);
    return (brightest + 0.05) / (darkest + 0.05);
  }

  const results = [];
  const elements = document.querySelectorAll('p, span, h1, h2, h3, h4, h5, h6, a, button, label, input');

  elements.forEach(el => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return;

    const textColor = parseRGB(style.color);
    let bgColor = parseRGB(style.backgroundColor);

    // If bg is transparent, traverse up parent tree
    let parent = el.parentElement;
    while ((!bgColor || style.backgroundColor.includes('rgba(0, 0, 0, 0)')) && parent) {
      const pStyle = window.getComputedStyle(parent);
      const parsed = parseRGB(pStyle.backgroundColor);
      if (parsed && !pStyle.backgroundColor.includes('rgba(0, 0, 0, 0)')) {
        bgColor = parsed;
        break;
      }
      parent = parent.parentElement;
    }

    if (textColor && bgColor) {
      const ratio = contrastRatio(textColor, bgColor);
      if (ratio < 4.5 && el.textContent.trim().length > 0) {
        results.push({
          tag: el.tagName,
          text: el.textContent.trim().substring(0, 40),
          ratio: ratio.toFixed(2),
          textColor: style.color,
          bgColor: `rgb(${bgColor.join(',')})`,
          className: el.className
        });
      }
    }
  });

  return results.slice(0, 15);
})();
```

### High-Risk Contrast Traps
1. **Dark-on-Dark Traps**: Slate gray `#64748b` on dark theme `#0f172a` (ratio ~2.8:1 FAIL).
2. **Light-on-Light Traps**: Pale silver `#cbd5e1` on white `#ffffff` (ratio ~1.6:1 FAIL).
3. **Muted Text / Disclaimers**: Small terms of service or timestamp text styled in overly faded colors.
4. **Disabled Inputs & Buttons**: Text faded to complete illegibility.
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
