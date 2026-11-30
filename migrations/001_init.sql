CREATE TABLE IF NOT EXISTS tickets (
    id text PRIMARY KEY,
    subject text NOT NULL,
    body text NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'classified', 'failed')),
    category text CHECK (category IN ('billing', 'technical', 'account', 'other')),
    priority text CHECK (priority IN ('low', 'medium', 'high')),
    summary text CHECK (btrim(summary) <> ''),
    classifier_version integer CHECK (classifier_version > 0),
    run_id uuid NOT NULL,
    attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
    failure_code text,
    created_at timestamptz(3) NOT NULL DEFAULT now(),
    updated_at timestamptz(3) NOT NULL DEFAULT now(),
    CHECK (
        (status = 'classified' AND category IS NOT NULL AND priority IS NOT NULL
            AND summary IS NOT NULL AND classifier_version IS NOT NULL)
        OR (status <> 'classified' AND category IS NULL AND priority IS NULL
            AND summary IS NULL AND classifier_version IS NULL)
    ),
    CHECK ((status = 'failed') = (failure_code IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS tickets_list ON tickets (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS tickets_by_category ON tickets (category, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS tickets_by_priority ON tickets (priority, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS tickets_stale ON tickets (classifier_version, id) WHERE status = 'classified';
CREATE INDEX IF NOT EXISTS tickets_pending ON tickets (id) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS ticket_outbox (
    run_id uuid PRIMARY KEY,
    ticket_id text NOT NULL REFERENCES tickets (id),
    created_at timestamptz NOT NULL DEFAULT now(),
    published_at timestamptz,
    next_publish_at timestamptz NOT NULL DEFAULT now(),
    lease_token uuid,
    lease_expires_at timestamptz,
    publish_attempts integer NOT NULL DEFAULT 0,
    CHECK ((lease_token IS NULL) = (lease_expires_at IS NULL))
);

CREATE INDEX IF NOT EXISTS ticket_outbox_due ON ticket_outbox (next_publish_at, created_at, run_id)
    WHERE published_at IS NULL;
