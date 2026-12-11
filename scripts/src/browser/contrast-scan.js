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
