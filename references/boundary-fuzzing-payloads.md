# Boundary Value Analysis (BVA) & Fuzzing Payloads

Use these exact boundary test cases when fuzzing forms, URL parameters, headers, and API payloads.

---

## 1. String & Text Inputs

### Empty & Whitespace
- `""` (Empty string)
- `" "` (Single space)
- `"     "` (Tabs and multiple spaces)
- `"\n\r\t"` (Control characters)
- `" Leading and trailing whitespace "` (Verify trimming)

### Length Boundaries
- Minimum valid (1 char, e.g. `"A"`)
- Field max boundary (e.g. 255 chars, 1000 chars)
- Field max + 1 char (Should trigger validation error, never DB truncation error or 500)
- Super-long string without spaces (e.g. 2000 chars of `"A"`, tests container overflow and wrap)

### Special Characters & Encoding
- Standard symbols: `!@#$%^&*()_+=-[]{}|;':",./<>?`
- Quotes and slashes: `"'\/\\`
- URL encoding: `%20`, `%00` (Null byte injection)

### Unicode, Emojis & Internationalization
- Standard Emojis: `😀🚀🎉🔥`
- Complex combined Emojis: `👨‍👩‍👧‍👦` (Zero Width Joiners)
- Non-Latin Scripts: `こんにちは`, `مرحبا`, `שלום`, `Привет`, `नमस्ते`
- Right-to-Left (RTL) strings (Tests UI layout inversion / bidi bugs)
- Accented characters: `é, è, ê, ñ, ü, ç, å`

### Security Probes (Input Sanitization)
- XSS: `<script>alert(1)</script>`
- XSS image event: `<img src=x onerror=alert(1)>`
- SQLi probe: `' OR '1'='1`
- Template injection: `{{7*7}}`, `${7*7}`

---

## 2. Numeric Inputs

### Standard Boundaries
- `0` (Zero boundary)
- `-1` (Negative boundary for quantities/prices)
- `-0`
- `0.0001` (Micro decimals)
- `999999999999` (Integer overflow check)
- `2147483647` (32-bit signed int max)
- `9007199254740991` (JS Number.MAX_SAFE_INTEGER)

### Format & Type Coercion
- `1e5` (Scientific notation)
- `NaN` / `Infinity` / `-Infinity`
- Currency strings where numbers expected: `"$100"`, `"100 USD"`, `"100,00"` (comma vs dot decimal)
- Commas: `"1,000.50"`

---

## 3. Date & Time Inputs

- Leap day: `2024-02-29`
- Non-leap leap day: `2025-02-29` (Invalid date)
- Year boundaries: `1970-01-01`, `2038-01-19` (Unix 32-bit timestamp overflow), `9999-12-31`
- Inverted ranges: Start Date > End Date
- Timezones: UTC vs local midnight offsets
