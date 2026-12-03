import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import postgres from 'postgres';
import { Queue } from 'bullmq';
import { dataLab, proxy, until } from './lab.mjs';
import { receiver } from './receiver.mjs';
import { verifyLegacyDatabase } from './legacy.mjs';

const root = fileURLToPath(new URL('../../',import.meta.url));
const lab = dataLab(), children = new Map(), close = [];
const secret = () => randomBytes(32).toString('hex');
const env = { ...process.env, NODE_ENV:'test', JWT_SECRET:secret(), WIDGET_JWT_SECRET:secret(),
  ADMIN_JWT_SECRET:secret(), ADMIN_API_KEY:secret(), TOKEN_ENCRYPTION_KEY:secret(),
  ADMIN_EMAIL:'test@example.invalid', ADMIN_PASSWORD_HASH:'scrypt-v1:'+secret().slice(0,32)+':'+secret()+secret(),
  LOG_LEVEL:'low', OPENROUTER_API_KEY:'fixture', TURN_QUEUE_MODE:'inline', DURABLE_TURN_QUEUE:'1', REQUIRE_SYNC_STANDBY:'1', REQUIRE_TURN_ID:'1', READY_CACHE_SECONDS:'5', PIX_SUPPORT_TENANT:'synthetic',
  WORKSPACE_PUBLIC_ORIGIN:'http://localhost', DATABASE_URL:'', REDIS_URL:'' };
async function tool(script, args = [], overrides = {}, expected = 0) {
  const child = spawn(process.execPath,[script,...args],{ cwd:root,env:{...env,...overrides},stdio:['ignore','pipe','pipe'],windowsHide:true });
  let error = ''; child.stderr.on('data',data => { error += data; }); child.stdout.resume();
  const [code] = await once(child,'exit');
  assert.equal(code,expected,error);
}
async function origin() {
  const sock = createServer(); sock.listen(0,'127.0.0.1'); await once(sock,'listening');
  const port = sock.address().port; await new Promise(resolve => sock.close(resolve));
  const child = spawn(process.execPath,['--experimental-test-module-mocks','--import','./scripts/ha/provider-fixture.mjs','server/dist/index.js'],
    { cwd:root, env:{...env,PORT:String(port)}, stdio:['ignore','pipe','pipe'],windowsHide:true });
  children.set(port,child);
  let error = ''; const observe = data => { error = (error+data).slice(-1400); };
  child.stderr.on('data',observe); child.stdout.on('data',observe);
  try { await until(async () => {
    if (child.exitCode !== null) throw new Error('Origin exited: '+error);
    return ready(port);
  },180000); } catch (err) {
    const health = await fetch(url(port,'/api/health')).then(r => r.text(),() => 'HTTP unavailable');
    throw new Error(health+' '+error, {cause:err});
  }
  return port;
}
const url = (port,path) => 'http://127.0.0.1:'+port+path;
const ready = async port => fetch(url(port,'/api/ready'),{signal:AbortSignal.timeout(4500)}).then(r => r.ok,() => false);
async function request(port,path,token,body,signal) {
  const r = await fetch(url(port,path),{signal:signal ?? AbortSignal.timeout(25000),method:body?'POST':'GET',
    headers:{authorization:'Bearer '+token,...(body && {'content-type':'application/json'})},body:JSON.stringify(body)});
  const data = await r.json();
  return { status:r.status, data };
}
try {
  const ports = await lab.start();
  const pg = await proxy(ports.primary), cache = await proxy(ports.cache);
  close.push(() => pg.close(),() => cache.close());
  env.DATABASE_URL = 'postgres://postgres:'+lab.password+'@127.0.0.1:'+pg.port+'/aiwidget_dev';
  env.REDIS_URL = 'redis://127.0.0.1:'+cache.port;
  const sql = postgres(env.DATABASE_URL,{max:2,onnotice() {}});
  close.push(() => sql.end({timeout:1}));
  await sql`create extension vector`;
  await Promise.all([tool('server/ops/migrate.mjs'),tool('server/ops/migrate.mjs')]);
  assert.equal((await sql`select name from support_schema_migrations order by name desc limit 1`)[0].name,'012-durable-turns.sql');
  await sql`update support_schema_migrations set checksum='drift' where name='011-origin-readiness.sql'`;
  await tool('server/ops/migrate.mjs',[],{},1);
  const migration = await readFile(new URL('../../server/src/migrations/011-origin-readiness.sql',import.meta.url),'utf8');
  await sql`update support_schema_migrations set checksum=${createHash('sha256').update(migration.replaceAll('\r\n','\n')).digest('hex')} where checksum='drift'`;
  await tool('server/ops/migrate.mjs');
  await verifyLegacyDatabase(sql, env.DATABASE_URL, tool);
  process.stdout.write('Concurrent migrations and checksum rejection passed.\n');
  await sql.unsafe('create database pix_fixture');
  env.PIX_RECEIPTS_DATABASE_URL = env.DATABASE_URL.replace('/aiwidget_dev','/pix_fixture');
  const pix = postgres(env.PIX_RECEIPTS_DATABASE_URL,{max:2}); close.push(() => pix.end({timeout:1}));
  const external = await receiver(pix); close.push(() => external.close());
  env.DRILL_PROVIDER = external.url;
  const tenant = env.PIX_SUPPORT_TENANT;
  const id = 'sik_'+randomUUID().replaceAll('-',''), credential = id+'.'+randomBytes(32).toString('base64url');
  await sql`insert into tenants(id,name,api_base_url,service_token,config) values(${tenant},'Test','','',
    '{"maxContextBytes":1000000,"maxEventWindowHours":24,"maxLogLines":100,"maxDocs":5,"modelPolicy":"fast"}')`;
  await sql`insert into integration_credentials(tenant_id,id,token_hash) values(${tenant},${id},${createHash('sha256').update(credential).digest('hex')})`;
  const a = await origin(), b = await origin();
  const queue = new Queue('support-ai-turns-v1',{connection:{host:'127.0.0.1',port:cache.port}});
  try {
    await queue.pause();
    await until(async () => !await ready(a) && !await ready(b));
  } finally { await queue.resume(); await queue.close(); }
  await until(() => ready(a));
  lab.suspend('standby');
  try { await until(async () => !await ready(a)); } finally { lab.resume('standby'); }
  await until(() => ready(a));
  process.stdout.write('Paused the synchronous replica and the origin stopped admitting traffic.\n');
  pg.route(ports.standby);
  await until(async () => (await fetch(url(a,'/api/health'))).ok && !await ready(a));
  pg.route(ports.primary);
  await until(() => ready(a));
  process.stdout.write('Read-only replica kept health green and correctly failed readiness.\n');
  const issue = await request(a,'/api/widget/sessions',credential,{userId:'person',mcpServers:[{id:'pixlojista',url:'https://fixture.example/mcp',accessToken:'synthetic'}]});
  assert.equal(issue.status,200); const token = issue.data.jwt;
  const context = JSON.parse(await readFile(new URL('../../integration/v4/context.example.json',import.meta.url),'utf8'));
  Object.assign(context.userState,{userId:'person',tenantId:tenant});
  const body = { message:'Prepare a synthetic message',context,clientTurnId:randomUUID() };
  assert.equal((await request(a,'/api/cases',token,{message:body.message,context})).status,428);
  const result = await request(b,'/api/cases',token,body);
  assert.equal(result.status,200,JSON.stringify(result.data));
  const path = '/api/cases/'+result.data.case.id;
  const proposal = result.data.aiMessage.id;
  const receipt = await request(a,'/api/turns/'+body.clientTurnId+'/status',token);
  assert.equal(receipt.data.state,'complete');
  assert.equal(receipt.data.value.aiMessage.id,proposal);
  assert.equal((await request(a,'/api/cases',token,body)).data.aiMessage.id,proposal);
  const resumePath = '/api/turns/'+body.clientTurnId+'/resume-creation';
  assert.equal((await request(a,resumePath,token,{})).data.aiMessage.id,proposal);
  assert.equal((await request(a,'/api/cases',token,{...body,message:'changed'})).status,409);
  const other = await request(b,'/api/widget/sessions',credential,{userId:'other'});
  assert.equal((await request(a,path,other.data.jwt)).status,404);
  assert.equal((await request(a,resumePath,other.data.jwt,{})).status,404);
  process.stdout.write('Two origins shared the session and proposal; duplicate turn, changed payload and owner isolation passed.\n');
  const confirm = {content:'confirm',replyToMessageId:proposal,clientTurnId:randomUUID()};
  const abort = new AbortController();
  const sending = request(a,path+'/messages',token,confirm,abort.signal).catch(()=>undefined);
  let effect;
  external.committed.then(value => { effect = value; });
  await until(() => Boolean(effect));
  const worker = children.get(effect.port), dead = once(worker,'exit');
  worker.kill('SIGKILL'); await dead; abort.abort(); await sending;
  const survivor = effect.port === a ? b : a;
  assert.equal((await sql`select state from action_proposals where id=${effect.id}`)[0].state,'executing');
  // Drain replicated Redis bytes before this controlled promotion. Asynchronous loss is tested separately.
  await until(() => {
    const offset = (alias,field) => lab.exec(alias,'redis-cli','info','replication').match(new RegExp(field+':(\\d+)'))?.[1];
    return Number(offset('replica','slave_repl_offset')) >= Number(offset('cache','master_repl_offset'));
  });
  lab.stop('primary'); lab.stop('cache');
  assert.equal(lab.psql('standby','select pg_is_in_recovery()'),'t');
  lab.psql('standby','select pg_promote(true,10)');
  lab.exec('replica','redis-cli','replicaof','no','one');
  pg.route(ports.standby); cache.route(ports.replica);
  await until(async () => !await ready(survivor));
  await lab.addStandby('standby','replacement');
  await until(() => ready(survivor),45000);
  await pix`update integration_operations set status=0 where request_id=${effect.id}`;
  await tool('server/ops/reconcile-pix.mjs',[effect.id],{},2);
  assert.equal((await sql`select state from action_proposals where id=${effect.id}`)[0].state,'executing');
  await pix`update integration_operations set status=202 where request_id=${effect.id}`;
  // Advance only the sweep's observation delay for this synthetic crashed worker.
  await sql`update action_proposals set updated_at=now()-interval '2 minutes' where id=${effect.id}`;
  await Promise.all([tool('server/ops/reconcile-pix.mjs',['--pending']),tool('server/ops/reconcile-pix.mjs',['--pending'])]);
  const history = await request(survivor,path,token);
  assert.equal(history.status,200);
  const receipts = history.data.messages.filter(m => m.content.includes(effect.id));
  assert.equal(receipts.length,1);
  assert.equal(Number((await sql`select count(*) from audit_log where action='action_receipt_verified'`)[0].count),1);
  assert.equal((await sql`select state from action_proposals where id=${effect.id}`)[0].state,'completed');
  const replay = await request(survivor,path+'/messages',token,confirm);
  assert.equal(replay.status,200);
  assert.equal(replay.data.message.id,receipts[0].id);
  assert.equal(external.calls(),1);
  assert.equal(Number((await pix`select count(*) from integration_operations`)[0].count),1);
  process.stdout.write('Killed worker after receiver commit; fenced both primaries, promoted replicas, verified one dispatch, one receipt and one audit entry.\n');
  const {sid} = JSON.parse(Buffer.from(token.split('.')[1],'base64url'));
  assert.equal(lab.exec('replica','redis-cli','del','support:session-mcp:'+sid),'1');
  const recoveryBody = {...body,clientTurnId:randomUUID()};
  const recovered = await request(survivor,'/api/cases',token,recoveryBody);
  assert.equal(recovered.status,200);
  // A binding issued by an older version may exist only in Redis.
  await sql`delete from support_mcp_sessions where sid=${sid}`;
  const legacyBody = {...body,clientTurnId:randomUUID()};
  const lost = await request(survivor,'/api/cases',token,legacyBody);
  assert.equal(lost.data.error,'SESSION_MCP_EXPIRED');
  const fresh = await request(survivor,'/api/widget/sessions',credential,{userId:'person',mcpServers:[{id:'pixlojista',url:'https://fixture.example/mcp',accessToken:'synthetic'}]});
  assert.equal((await request(survivor,'/api/cases',fresh.data.jwt,legacyBody)).status,200);
  assert.equal(external.calls(),1);
  process.stdout.write('Recovered the encrypted session after Redis loss; a legacy session resumed after renewal.\n');
  lab.exec('standby','sh','-ec',
    'pg_dump -U postgres -Fc aiwidget_dev -f /tmp/drill.dump && createdb -U postgres restored && pg_restore -U postgres -e -d restored /tmp/drill.dump');
  assert.equal(lab.exec('standby','psql','-U','postgres','-d','restored','-Atc',
    "select count(*) from action_proposals where state='completed' and exists(select from pg_extension where extname='vector')"),'1');
  process.stdout.write('Restored pgvector, proposal and history into a separate database.\n');
} finally {
  for (const child of children.values()) if (child.exitCode === null && child.signalCode === null) {
    const ended = once(child,'exit'); child.kill('SIGKILL'); await ended;
  }
  try { for (const fn of close.reverse()) await fn(); } finally { lab.close(); }
}
