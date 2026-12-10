# Login site

The login server reads accounts from Supabase; it does not fall back to a local
account database. Users log in with their email address and password.
Passwords are stored as salted scrypt hashes. The signup form collects name,
matric number, sex, L.G.A., state of origin, and date of birth in `YYYYMMDD`
format. These profile fields and the email are stored with the account. After
signup/login, users can upload a private passport picture up to 10 MB in JPEG,
PNG, GIF, WebP, BMP, or AVIF format.

## Configure Supabase

1. Create a Supabase project.
2. Run [supabase-schema.sql](./supabase-schema.sql) in the Supabase SQL Editor.
   Row-level security is enabled, and browser roles are not granted access to
   the account or session tables. The script also creates/updates a private
   passport-image bucket. If the tables already exist, run the script again to
   add the profile columns and bucket configuration, then restart the server.
   Existing accounts have no email address by default. Before switching those
   users to email login, set an email for each account in the SQL Editor, for
   example:
   ```sql
   UPDATE public.accounts
   SET email = lower(trim('person@example.com'))
   WHERE matric = 'EXISTING-MATRIC';
   ```
   Repeat with each user's real email and matric number. An account without an
   email cannot log in using the new email login.
3. Copy `.env.example` to `.env`. Set `SUPABASE_URL` to the project URL and
   `SUPABASE_SERVICE_ROLE_KEY` to the project's service-role key. Keep `.env`
   private; never put the service-role key in browser code or commit it.
4. Configure Gmail password-reset email in `.env`: set `GMAIL_USER` to the Gmail
   sender address and `GMAIL_APP_PASSWORD` to a Gmail App Password (not the
   normal account password). Enable 2-Step Verification on the Google account
   before creating an App Password. Existing deployments using `SMTP_USER` and
   `SMTP_APP_PASSWORD` remain supported as fallbacks.
5. Run `npm start` and open `http://127.0.0.1:3000`.

The password-reset flow emails a single-use 6-digit code that expires after 30
minutes and is locked after five incorrect attempts. Password reset requires
the `password_resets` table and its `attempts` column from `supabase-schema.sql`
and valid Gmail credentials. Re-run the schema SQL to add the column to an
existing project; the migration is safe to run on existing tables.

For deployment, set `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `PORT` as
private environment variables on the hosting provider. Run `npm start` as the
web service command. In production, the server listens on `0.0.0.0` and sets
secure session cookies.

## Move existing local accounts

Account migration is opt-in. If `users.sqlite` or `users.json` contains existing
accounts, copy `.env.example` to `.env`, configure Supabase, then run
`npm run migrate:accounts`. The migration uploads names, matric numbers, any
email already present in the local record, salts, and password hashes in
batches. It does not upload plaintext passwords; online accounts with an
already-used matric number are left unchanged. If a migrated account has no
email, assign one in Supabase before the user attempts to log in.
