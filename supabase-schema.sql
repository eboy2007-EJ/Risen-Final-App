CREATE TABLE IF NOT EXISTS public.accounts (
  matric text PRIMARY KEY NOT NULL,
  email text,
  name text NOT NULL,
  sex text NOT NULL DEFAULT '',
  lga text NOT NULL DEFAULT '',
  state_of_origin text NOT NULL DEFAULT '',
  date_of_birth text NOT NULL DEFAULT '',
  first_name text NOT NULL DEFAULT '',
  last_name text NOT NULL DEFAULT '',
  job_title text NOT NULL DEFAULT '',
  timezone text NOT NULL DEFAULT '',
  salt text NOT NULL,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS sex text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS lga text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS state_of_origin text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS date_of_birth text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS first_name text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS last_name text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS job_title text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS accounts_email_unique_idx
  ON public.accounts (lower(email))
  WHERE email IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.sessions (
  session_hash text PRIMARY KEY NOT NULL,
  matric text NOT NULL REFERENCES public.accounts (matric) ON DELETE CASCADE,
  name text NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS sessions_expires_at_idx
  ON public.sessions (expires_at);

CREATE TABLE IF NOT EXISTS public.password_resets (
  token_hash text PRIMARY KEY NOT NULL,
  email text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0
);

ALTER TABLE public.password_resets
  ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS password_resets_email_created_at_idx
  ON public.password_resets (email, created_at DESC);

CREATE INDEX IF NOT EXISTS password_resets_expires_at_idx
  ON public.password_resets (expires_at);

ALTER TABLE public.accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.password_resets ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.accounts FROM anon, authenticated;
REVOKE ALL ON TABLE public.sessions FROM anon, authenticated;
REVOKE ALL ON TABLE public.password_resets FROM anon, authenticated;
GRANT ALL ON TABLE public.accounts TO service_role;
GRANT ALL ON TABLE public.sessions TO service_role;
GRANT ALL ON TABLE public.password_resets TO service_role;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'passports',
  'passports',
  false,
  10485760,
  ARRAY['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/bmp', 'image/avif']
)
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = 10485760,
    allowed_mime_types = EXCLUDED.allowed_mime_types;
