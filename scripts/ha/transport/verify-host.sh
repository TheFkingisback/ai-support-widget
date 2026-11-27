#!/usr/bin/env bash
# Read-only host checks, except that /api/ready performs its normal application probe.
set -Eeuo pipefail
cd /opt/support-ai-live
phase=${1:-before}
[[ $phase == before || $phase == after ]]
host=$(hostname -s)
[[ $host == edu || $host == fkb1 || $host == fkb2 ]]
sql() { docker exec "$1" psql -XAtq -v ON_ERROR_STOP=1 -U aiwidget -d aiwidget -c "$2"; }
running() { docker inspect -f '{{.State.Running}}' "$1"; }
if [[ $host == edu ]]; then
  pg=ai-support-widget-postgres-1
  cache=ai-support-widget-redis-1
  if [[ $phase == before ]]; then
    [[ $(sql "$pg" "select count(*) from pg_stat_replication where application_name in ('support_fkb1','support_fkb2') and state='streaming'") == 2 ]]
    docker exec "$cache" redis-cli info replication | tr -d '\r' | grep -Fx connected_slaves:2 >/dev/null
    [[ $(running ai-support-widget-server-1) == true ]]
    sql "$pg" "select application_name || ' replay lag in bytes ' || pg_wal_lsn_diff(pg_current_wal_flush_lsn(),replay_lsn) from pg_stat_replication order by application_name"
  else
    for name in ai-support-widget-server-1 "$pg" "$cache"; do
      [[ $(running "$name") == false && $(docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' "$name") == no ]]
    done
  fi
else
  pg=support-live-pg
  info=$(docker exec -i support-live-redis sh -ec 'read -r REDISCLI_AUTH; export REDISCLI_AUTH; redis-cli INFO replication' < target.redis | tr -d '\r')
  systemctl is-active --quiet support-ai-backup.timer
  if [[ $phase == after ]] && docker inspect support-source-link >/dev/null 2>&1; then
    [[ $(running support-source-link) == false ]]
  fi
  [[ $(sql "$pg" 'select count(*) from support_origin_probe') == 1 ]]
  if [[ $phase == before || $host == fkb2 ]]; then
    expected=support-source
    if [[ $phase == after ]]; then expected=support-fkb1; fi
    [[ $(sql "$pg" 'select pg_is_in_recovery()') == t ]]
    [[ $(sql "$pg" "select sender_host from pg_stat_wal_receiver where status='streaming'") == "$expected" ]]
    grep -Fx master_link_status:up <<< "$info" >/dev/null
    grep -Fx "master_host:$expected" <<< "$info" >/dev/null
  else
    [[ $(sql "$pg" 'select pg_is_in_recovery()') == f ]]
    [[ $(sql "$pg" "select count(*) from pg_stat_replication where application_name='support_fkb2' and state='streaming' and sync_state='sync'") == 1 ]]
    grep -Fx role:master <<< "$info" >/dev/null
    grep -Fx connected_slaves:1 <<< "$info" >/dev/null
  fi
fi
if [[ $phase == before ]]; then
  [[ $(running support-live-app-server-1) == false ]]
else
  curl --noproxy '*' --max-time 15 -fsS -H 'Host: support-ai.pontes.uk' http://127.0.0.1:22780/api/ready |
    python3 -c 'import json,sys; assert json.load(sys.stdin)["ok"] is True'
fi
printf '%s passed %s checks\n' "$host" "$phase"
