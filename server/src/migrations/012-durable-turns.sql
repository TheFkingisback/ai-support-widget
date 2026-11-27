CREATE TABLE support_mcp_sessions (
  sid text PRIMARY KEY,
  payload text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX support_mcp_sessions_expiry ON support_mcp_sessions (expires_at);

CREATE TABLE support_queue_turns (
  queue text NOT NULL,
  turn_id text NOT NULL,
  generation uuid NOT NULL,
  payload text,
  outcome text,
  retryable boolean NOT NULL DEFAULT false,
  dispatch_after timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '1 hour',
  PRIMARY KEY (queue, turn_id),
  CHECK ((payload IS NULL) <> (outcome IS NULL))
);
CREATE INDEX support_queue_dispatch ON support_queue_turns (queue, dispatch_after) WHERE outcome IS NULL;
CREATE INDEX support_queue_expiry ON support_queue_turns (expires_at);
