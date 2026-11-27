import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import postgres from 'postgres';

export async function verifyLegacyDatabase(primary, url, tool) {
  await primary`create database legacy_fixture`;
  const database = new URL(url);
  database.pathname = '/legacy_fixture';
  const db = postgres(database.href, { max: 1, onnotice() {} });
  const environment = { DATABASE_URL: database.href };
  try {
    const source = new URL('../../server/src/migrations/', import.meta.url);
    for (const path of (await readdir(source)).filter(name => name.slice(0,3) <= '010').sort())
      await db.unsafe(await readFile(new URL(path,source),'utf8')).simple();
    // 010 would delete this synthetic orphan if legacy SQL were accidentally replayed.
    await db`insert into widget_turn_requests(tenant_id,user_id,client_id,fingerprint,case_id,result)
      values ('legacy','owner','00000000-0000-4000-8000-000000000000','fixture','orphan','{"value":{}}')`;
    await tool('server/ops/migrate.mjs', [], environment, 1);
    await tool('server/ops/migrate.mjs', ['--baseline-be3d77a93732'], environment);
    await tool('server/ops/migrate.mjs', [], environment);
    assert.equal((await db`select count(*) from widget_turn_requests where case_id='orphan'`)[0].count,'1');
  } finally { await db.end(); }
}
