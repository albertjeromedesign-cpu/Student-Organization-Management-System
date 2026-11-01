# Google authentication setup

Google sign-in is optional and stays disabled until the OAuth client ID,
client secret, callback URI, and allowed Workspace domain(s) are configured.
Do not copy OAuth secrets into source control.

1. In Google Cloud Console, create a Web application OAuth client. Add the
   application's callback URI to **Authorized redirect URIs** exactly as
   configured in `GOOGLE_OAUTH_REDIRECT_URI`. For local development, this is
   `http://localhost:3000/auth/google/callback`; deployed environments must
   use their exact HTTPS callback URI. Google rejects a URI mismatch.
2. Set `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, and
   `GOOGLE_OAUTH_REDIRECT_URI` in the project's root `.env` file or deployment
   environment. For compatibility with existing local `.env` files, the
   loader also accepts `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and
   `GOOGLE_CALLBACK_URL`; the `GOOGLE_OAUTH_*` names take precedence when set.
3. Ask CSPC IT for the actual Google Workspace email domain(s), then set them
   as a comma-separated list in `GOOGLE_OAUTH_ALLOWED_DOMAINS`. The
   compatibility name `GOOGLE_ALLOWED_DOMAINS` is also accepted. The app denies
   Google sign-in if this setting is empty or the verified Google `hd` and
   email domains do not exactly match the configured allowlist. Do not guess a
   domain or use a wildcard. Client ID, client secret, callback URI, and this
   allowlist are all required; having only the OAuth credentials does not
   enable sign-in.
   At startup, the server logs the names of any missing Google settings. This
   diagnostic never prints credential values.
4. Apply `database/migrations/038_google_oauth_subject.sql` to existing
   databases before enabling the feature. Fresh databases get the nullable,
   unique `users.google_subject` column from `database/schema.sql`.
   Apply `database/migrations/039_google_profile_photo.sql` to store the latest
   verified Google profile photo URL for linked accounts.
5. Restart the application and test login, registration, cancellation, an
   unapproved domain, and an already-linked account.

The OAuth flow requests only `openid`, `email`, and `profile`, uses session-bound
state, nonce, and PKCE, and verifies the Google ID token on the server. Existing
ORBIT accounts may be linked at login only when the Google email is verified,
the Google hosted-domain claim matches the configured CSPC allowlist, and the
normalized address exactly matches the ORBIT account email. Google registration
does not create duplicate accounts or grant roles beyond the existing student
registration behavior.

Student ID remains optional because it is optional in the existing registration
rules. First name, last name, and active College Department are the current
required profile details. The existing registration flow places new student
accounts in `pending` status pending administrator activation; Google
registration preserves that restriction and does not bypass it to create an
active session.

For linked accounts, the verified Google ID token's `picture` claim is stored
only after its URL is validated as HTTPS and hosted by `googleusercontent.com`.
The photo URL is refreshed after each successful Google sign-in (including
sign-in that links an existing account). ORBIT does not request offline access
or retain Google refresh tokens, so an updated Google photo is not guaranteed
to appear until the user authenticates again. If the claim is missing or
invalid, the app clears the cached URL and uses its default avatar. Individual
profile photos are read-only in ORBIT; users can change them in their Google
Account at https://myaccount.google.com/. Organization logos and member-owned
directory images are separate and retain their existing behavior.
