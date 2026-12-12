# Supabase notes

- Set `supabase: { url, anonKeyEnv, publicTables }` in `.qa/config.json` and put the anon key in `.qa/.env`. Never the service-role key.
- Roles with `auth: "supabase-password"` sign in through `/auth/v1/token`; the first two become users A and B for `rls`.
- `rls` is read-only (GET with `limit=20`). Anonymous rows on a table outside `publicTables` is a verified P0; identical rows for A and B is an unverified P1 to check against the policies (`auth.uid()`).
- Supabase's local inbox (Inbucket/Mailpit) can serve as the mail catcher for sign-up and reset.
- Sign-up may be disabled project-wide (`enable_signup`); confirm the module with the user rather than assuming.
