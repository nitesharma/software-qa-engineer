# Clerk notes

- Roles with `auth: "clerk-testing-token"` use `@clerk/testing`; put `CLERK_SECRET_KEY` (a development instance key) in `.qa/.env`.
- Clerk's hosted sign-in has CAPTCHA and bot protection: sign-up through the UI goes to "needs a manual check" unless the testing token is set up.
- Test users should be on the development instance; never use production Clerk keys for automated sign-up.
