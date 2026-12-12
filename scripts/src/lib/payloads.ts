// Fuzz payloads, taken from references/boundary-fuzzing-payloads.md.
export const XSS_MARKER = 'qa-xss-7f3a';

export type PayloadCategory =
  | 'empty' | 'whitespace' | 'long' | 'special' | 'unicode'
  | 'xss' | 'sqli' | 'template' | 'numeric' | 'date';

export const payloads: Record<PayloadCategory, string[]> = {
  empty: [''],
  whitespace: [' ', '     ', '\n\r\t', ' Leading and trailing whitespace '],
  long: ['A'.repeat(2000)],
  special: ['!@#$%^&*()_+=-[]{}|;\':",./<>?', '"\'\\/\\\\', '%20', '%00'],
  unicode: [
    '😀🚀🎉🔥',
    '👨‍👩‍👧‍👦',
    'こんにちは', 'مرحبا', 'שלום', 'Привет', 'नमस्ते',
    'é, è, ê, ñ, ü, ç, å',
  ],
  xss: [
    `<script>alert('${XSS_MARKER}')</script>`,
    `<img src=x onerror=alert('${XSS_MARKER}')>`,
  ],
  sqli: ["' OR '1'='1"],
  template: ['{{7*7}}', '${7*7}'],
  numeric: [
    '0', '-1', '-0', '0.0001', '999999999999', '2147483647', '9007199254740991',
    '1e5', 'NaN', 'Infinity', '-Infinity',
    '$100', '100 USD', '100,00', '1,000.50',
  ],
  date: ['2024-02-29', '2025-02-29', '1970-01-01', '2038-01-19', '9999-12-31'],
};
