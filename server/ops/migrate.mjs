import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import postgres from 'postgres';

const directory = new URL('../src/migrations/', import.meta.url);
const args = process.argv.slice(2);
const baseline = args.length === 1 && args[0] === '--baseline-be3d77a93732';
if (args.length && !baseline) throw new Error('Unknown migration option');
const files = (await readdir(directory)).filter(n => /^\d{3}-[a-z0-9-]+\.sql$/.test(n)).sort();
if (!files.length || new Set(files.map(n => n.slice(0, 3))).size !== files.length) throw new Error('Invalid migration set');
const migrations = await Promise.all(files.map(async name => {
  const source = (await readFile(new URL(name, directory), 'utf8')).replaceAll('\r\n', '\n');
  const checksum = createHash('sha256').update(source).digest('hex');
  // 004 predates the runner and explicitly wraps its own transaction.
  const body = name === '004-action-proposals.sql' ? source.replace(/^BEGIN;\s*/, '').replace(/\s*COMMIT;\s*$/, '') : source;
  if (/^\s*(?:BEGIN|START TRANSACTION|COMMIT|ROLLBACK)\s*;/im.test(body)) throw new Error('Unexpected transaction control in ' + name);
  return { name, checksum, body };
}));

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
const db = postgres(process.env.DATABASE_URL, { max: 1, onnotice() {} });
try {
  await db.begin(async tx => {
    await tx`select pg_advisory_xact_lock(726054821194::bigint)`;
    const [objects] = await tx`select to_regclass('support_schema_migrations') as ledger,
      exists(select from pg_class where relnamespace=current_schema()::regnamespace and relkind in ('r','p')
        and not exists(select from pg_depend where classid='pg_class'::regclass and objid=pg_class.oid and deptype='e')) as existing`;
    const adopt = !objects.ledger && objects.existing;
    if (adopt && !baseline) throw new Error('Existing schema requires verified legacy baseline');
    if (adopt) {
      const expected = (await readFile(new URL('baseline.sha256', import.meta.url), 'utf8')).trim().split(/\r?\n/);
      const actual = migrations.filter(m => m.name.slice(0, 3) <= '010').map(m => m.checksum + '  ' + m.name);
      if (actual.join('\n') !== expected.join('\n')) throw new Error('Legacy migration sources differ');
      const [schema] = await tx`select to_regclass('widget_turn_case') is not null and
        to_regclass('audit_case_retention') is not null and to_regclass('product_suggestions') is not null and
        exists(select from pg_trigger where tgname='tenant_admin_key_mirror' and tgrelid='tenants'::regclass) as verified`;
      if (!schema.verified) throw new Error('Legacy schema does not match the verified release');
    }
    await tx`create table if not exists support_schema_migrations
      (name text primary key, checksum text not null, applied_at timestamptz not null default now())`;
    const applied = await tx`select name,checksum from support_schema_migrations order by name`;
    if (!applied.every((m, i) => migrations[i]?.name === m.name && migrations[i]?.checksum === m.checksum))
      throw new Error('Applied migration history differs from this image');
    for (const { name, checksum, body } of migrations.slice(applied.length)) {
      if (!(adopt && name.slice(0, 3) <= '010')) await tx.unsafe(body).simple();
      await tx`insert into support_schema_migrations (name,checksum) values (${name},${checksum})`;
    }
  });
  process.stdout.write('Migration history verified and committed.\n');
} catch (err) {
  process.stderr.write((err instanceof Error ? err.message : 'Migration failed') + '\n');
  process.exitCode = 1;
} finally { await db.end(); }
