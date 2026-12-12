# Next.js notes

- `stack` records `framework: nextjs` when a `next.config.*` file exists.
- Pages hydrate after load: client-side redirects and auth guards can run after the first paint, so judge a page after it settles.
- Read `app/` or `pages/` for routes the crawler can't reach (dynamic segments, routes only linked after login), and `middleware.ts` for auth rules to compare against `auth-matrix`.
- Server Actions are POSTs: the read-only crawl never sends them.
