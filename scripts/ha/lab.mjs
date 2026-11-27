import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, connect } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

export async function until(check, ms = 30000) {
  const end = Date.now() + ms;
  do { if (await check()) return; await delay(200); } while (Date.now() < end);
  throw new Error('Timed out waiting for ' + check.toString().slice(0, 100));
}
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore','pipe','pipe'] }).trim();
export async function proxy(initialPort) {
  let target = initialPort;
  const sockets = new Set();
  const server = createServer(client => {
    const upstream = connect(target, '127.0.0.1');
    sockets.add(client);
    client.on('error', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
    client.on('close', () => { sockets.delete(client); upstream.destroy(); });
    upstream.on('close', () => client.destroy());
    upstream.pipe(client).pipe(upstream);
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return { port: server.address().port, route(port) { target = port; for (const s of sockets) s.destroy(); },
    close() { server.close(); for (const s of sockets) s.destroy(); } };
}

export function dataLab() {
  const network = 'support-drill-' + randomUUID();
  const password = randomBytes(24).toString('hex');
  const names = new Map();
  docker('network', 'create', network);
  function start(alias, port, args) {
    const id = docker('run','-d','--rm','--network',network,'--network-alias',alias,'-p','127.0.0.1::'+port,...args);
    names.set(alias,id);
    return Number(docker('port',id,String(port)).split(':').at(-1));
  }
  function exec(alias, ...args) { return docker('exec', names.get(alias), ...args); }
  function stop(alias) {
    const id = names.get(alias);
    docker('stop','--time','2',id); names.delete(alias);
  }
  const pg = 'pgvector/pgvector:pg16', redis = 'redis:7-alpine';
  const pgArgs = ['--tmpfs','/var/lib/postgresql/data','-e','POSTGRES_PASSWORD='+password,'-e','POSTGRES_DB=aiwidget_dev'];
  const psql = (alias, query) => exec(alias,'psql','-U','postgres','-d','aiwidget_dev','-AtX','-v','ON_ERROR_STOP=1','-c',query);
  async function addStandby(parent, name) {
    const port = start(name,5432,[...pgArgs,'-e','PGPASSWORD='+password,pg,'sh','-ec',
      'chown postgres:postgres "$PGDATA"; chmod 700 "$PGDATA"; gosu postgres pg_basebackup -h "$1" -U postgres -D "$PGDATA" -R -X stream -c fast; exec gosu postgres postgres -D "$PGDATA"','sh',parent]);
    await until(() => psql(parent,"select count(*) from pg_stat_replication where state='streaming'") === '1');
    psql(parent,"alter system set synchronous_standby_names='*'");
    psql(parent,'select pg_reload_conf()');
    await until(() => psql(parent,"select count(*) from pg_stat_replication where sync_state='sync'") === '1');
    return port;
  }
  return {
    password, stop, psql, exec, addStandby,
    suspend(alias) { docker('pause', names.get(alias)); },
    resume(alias) { docker('unpause', names.get(alias)); },
    async start() {
      const primary = start('primary',5432,[...pgArgs,pg]);
      const cache = start('cache',6379,['--tmpfs','/data',redis,'redis-server','--appendonly','yes','--maxmemory-policy','noeviction']);
      await until(() => { try { return exec('primary','pg_isready','-h','127.0.0.1','-U','postgres') .includes('accepting connections'); } catch { return false; } });
      exec('primary','sh','-ec',"echo 'host replication postgres samenet scram-sha-256' >> /var/lib/postgresql/data/pg_hba.conf");
      psql('primary','select pg_reload_conf()');
      const standby = await addStandby('primary','standby');
      const replica = start('replica',6379,['--tmpfs','/data',redis,'redis-server','--replicaof','cache','6379','--appendonly','yes','--maxmemory-policy','noeviction']);
      await until(() => exec('replica','redis-cli','info','replication').includes('master_link_status:up'));
      return { primary, standby, cache, replica };
    },
    close() {
      for (const alias of [...names.keys()].reverse()) stop(alias);
      docker('network','rm',network);
    },
  };
}
