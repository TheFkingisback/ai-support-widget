CREATE TABLE support_origin_probe (
  singleton boolean PRIMARY KEY CHECK (singleton),
  checked_at timestamptz NOT NULL
);
INSERT INTO support_origin_probe VALUES (true, now());
