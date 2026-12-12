# Shopify theme notes

- `stack` runs `shopify theme check --output json` when `layout/theme.liquid` exists and the Shopify CLI is installed: errors are P2, warnings P3.
- Test on a development or preview theme, never the live theme. Checkout runs only in test mode (Bogus Gateway or the payment provider's test mode) and stops before the final charge on a live store.
- Customer accounts, cart and checkout are Shopify-hosted: test them through the UI, not by calling store APIs.
