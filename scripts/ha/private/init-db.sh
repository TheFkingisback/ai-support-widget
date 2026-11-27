#!/usr/bin/env bash
set -euo pipefail
psql -v ON_ERROR_STOP=1 -U postgres -d support <<'SQL'
\set rep `cat /run/support/rep`
\set app `cat /run/support/app`
CREATE ROLE support_rep LOGIN REPLICATION PASSWORD :'rep';
CREATE ROLE support_app LOGIN PASSWORD :'app';
CREATE EXTENSION vector;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SQL
cat > "$PGDATA/pg_hba.conf" <<'HBA'
local all postgres peer
local all all scram-sha-256
hostssl replication support_rep all scram-sha-256
hostssl support support_app all scram-sha-256
hostssl support postgres all scram-sha-256
HBA
