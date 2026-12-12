# Auth and session checks (exploratory)

`auth-flows` and `auth-matrix` cover the repeatable checks. Use this list for what they can't automate, only for the modules the user confirmed in `auth-detect`. Use the run's throwaway account (`qa-test-<runId>@example.test`) or the configured test roles; never a real customer.

## Sign-up
- Required fields, email format and password rules are enforced on the server too (submit with browser validation bypassed).
- An already-registered email is rejected with a clear message that doesn't leak more than needed.
- If email verification is on, an unverified account can't reach private pages.
- The confirm-password field exists; a mismatch is blocked with a clear message.

## Login
- Correct credentials land on the right page for that role.
- Wrong password and unknown email fail with the same message.
- Repeated wrong passwords: is there rate limiting or a lockout, and does it say so? (Use the throwaway account only.)
- After logout, Back does not show private pages and the session cookie is gone.

## Forgot / reset password
- The link or code works once, then expires.
- The new password works; the old one no longer does.
- Requesting a reset for an unknown email gives the same message as for a known one.

## Show / hide password
- Each password field has a toggle that is keyboard-reachable and has an accessible name.
- Visibility resets to hidden after submit or navigation.

## Saved logins
- A real password manager's save and fill prompts (Chrome, Safari, 1Password) can't be automated: try them by hand and note the result.

## Sessions
- Two tabs: logging out in one ends the other on its next action.
- An expired or revoked session mid-flow sends the user to log in and returns them to where they were, without losing typed data where that matters.
- Remember me, if offered: the session survives a browser restart when ticked, and not when unticked.

## OTP, magic link and social
- With a local mail catcher (Mailpit, Inbucket, Supabase's local inbox), follow the code or link end to end.
- Without one, test up to sending and list the rest as "needs a manual check".
- Social login is tested only to the provider redirect unless a provider test account is configured.
