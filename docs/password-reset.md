# Password Reset Email Setup

Password reset emails use Gmail SMTP with Nodemailer. Do not use a Gmail account's normal password.

1. Enable 2-Step Verification for the Gmail account that will send CSPC ORBIT mail.
2. Create an App Password in the Google Account security settings. Copy it into the deployment secret store as `GMAIL_APP_PASSWORD`; the application removes whitespace when configuring SMTP.
3. Configure `GMAIL_USER` with that Gmail address and `APP_BASE_URL` with the public application origin, for example `https://orbit.example.edu`. Production reset links require HTTPS and are built from this configured origin, never from the incoming request host.
4. Apply `database/migrations/068_password_reset_tokens.sql` to an existing database before deploying this feature. Fresh installs using `database/schema.sql` or `database/hostinger-schema.sql` already include the table.

Keep all three values out of source control. The reset email is sent over Gmail SMTP on port 465 with TLS. Tokens are random, single-use, expire after 15 minutes, and only their SHA-256 hashes are stored. Automated tests mock Nodemailer and do not send email.
