CREATE TABLE IF NOT EXISTS users (
    id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
    name text UNIQUE NOT NULL,
    password bytea NOT NULL,
    admin boolean NOT NULL DEFAULT false,
    preferences jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS sessions (
    token bytea PRIMARY KEY,
    user_id text NOT NULL REFERENCES users ON DELETE CASCADE,
    expires timestamptz NOT NULL DEFAULT now() + interval '30 days'
);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
CREATE TABLE IF NOT EXISTS books (
    id text PRIMARY KEY,
    owner text NOT NULL REFERENCES users ON DELETE CASCADE,
    digest bytea NOT NULL,
    filename text NOT NULL,
    format text NOT NULL,
    size bigint NOT NULL,
    title text NOT NULL,
    author text NOT NULL,
    description text NOT NULL,
    language text NOT NULL,
    publisher text NOT NULL,
    isbn text NOT NULL,
    tags text[] NOT NULL DEFAULT '{}',
    shelves text[] NOT NULL DEFAULT '{}',
    favorite boolean NOT NULL DEFAULT false,
    finished boolean NOT NULL DEFAULT false,
    rating smallint NOT NULL DEFAULT 0 CHECK (rating BETWEEN 0 AND 5),
    cover bytea,
    cover_version integer NOT NULL DEFAULT 0,
    created timestamptz NOT NULL DEFAULT now(),
    last_read timestamptz,
    progress jsonb NOT NULL DEFAULT '{}',
    revision text NOT NULL DEFAULT '',
    seconds bigint NOT NULL DEFAULT 0,
    UNIQUE(owner, digest)
);
CREATE INDEX IF NOT EXISTS books_created ON books(owner, created DESC);
CREATE TABLE IF NOT EXISTS marks (
    id text PRIMARY KEY,
    book text NOT NULL REFERENCES books ON DELETE CASCADE,
    locator text NOT NULL,
    fraction double precision NOT NULL CHECK (fraction BETWEEN 0 AND 1),
    chapter text NOT NULL,
    quote text NOT NULL,
    color text NOT NULL,
    note text NOT NULL,
    style text NOT NULL DEFAULT 'highlight',
    tags text[] NOT NULL DEFAULT '{}',
    created timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE marks ADD COLUMN IF NOT EXISTS style text NOT NULL DEFAULT 'highlight';
ALTER TABLE marks ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS marks_by_book ON marks(book, created DESC);
CREATE TABLE IF NOT EXISTS reading_days (
    user_id text NOT NULL REFERENCES users ON DELETE CASCADE,
    day date NOT NULL,
    seconds bigint NOT NULL,
    PRIMARY KEY(user_id, day)
);
