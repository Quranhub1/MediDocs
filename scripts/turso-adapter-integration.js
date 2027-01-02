const { randomUUID } = require('node:crypto');
const { createClient } = require('@libsql/client');

const url = String(process.env.TURSO_TEST_DATABASE_URL || '').trim();
const authToken = String(process.env.TURSO_TEST_AUTH_TOKEN || '').trim();
const productionUrl = 'libsql://medidocs2-quranhub1.aws-us-west-2.turso.io';

if (!url || !authToken) {
  throw new Error('Set TURSO_TEST_DATABASE_URL and TURSO_TEST_AUTH_TOKEN for a disposable Turso database.');
}
if (url.replace(/\\/+$/, '').split('?')[0] === productionUrl) {
  throw new Error('Refusing to run write tests against the production medidocs2 database.');
}

const table = '_medidocs_adapter_probe_' + randomUUID().replace(/-/g, '');
const quotedTable = '"' + table + '"';
const client = createClient({ url, authToken });
async function main() {
  const { createD1Adapter } = await import('../cloudflare/libsql-d1-adapter.mjs');
  const db = createD1Adapter(client);
  let created = false;
  try {
    await client.execute('CREATE TABLE ' + quotedTable + ' (id INTEGER PRIMARY KEY, value TEXT NOT NULL)');
    created = true;

    const batch = await db.batch([
      db.prepare('INSERT INTO ' + quotedTable + ' (id,value) VALUES (?,?)').bind(1, 'before'),
      db.prepare('UPDATE ' + quotedTable + ' SET value=? WHERE id=? AND changes()=1').bind('after', 1),
      db.prepare('SELECT value FROM ' + quotedTable + ' WHERE id=?').bind(1)
    ]);
    if (Number(batch[0]?.meta?.changes) !== 1 || Number(batch[1]?.meta?.changes) !== 1 || batch[2]?.results?.[0]?.value !== 'after') {
      throw new Error('Ordered batch or changes() semantics did not match D1 expectations.');
    }
    console.log('PASS: ordered atomic batch and changes() condition');

    await db.prepare('DELETE FROM ' + quotedTable).run();
    let rolledBack = false;
    try {
      await db.batch([
        db.prepare('INSERT INTO ' + quotedTable + ' (id,value) VALUES (?,?)').bind(2, 'first'),
        db.prepare('INSERT INTO ' + quotedTable + ' (id,value) VALUES (?,?)').bind(2, 'duplicate')
      ]);
    } catch {
      rolledBack = true;
    }
    const afterRollback = await db.prepare('SELECT COUNT(*) AS count FROM ' + quotedTable).first();
    if (!rolledBack || Number(afterRollback?.count) !== 0) {
      throw new Error('Failed batch was not rolled back atomically.');
    }
    console.log('PASS: failed batch rolled back all writes');

    const writes = await Promise.allSettled(Array.from({ length: 10 }, (_, index) =>
      client.execute({
        sql: 'INSERT INTO ' + quotedTable + ' (id,value) VALUES (?,?)',
        args: [100 + index, 'concurrent-' + index]
      })
    ));
    const failedWrites = writes.filter((result) => result.status === 'rejected');
    if (failedWrites.length) {
      throw new Error('Concurrent 10-writer probe had ' + failedWrites.length + ' failed writes: ' + failedWrites.map((item) => item.reason?.message || String(item.reason)).join('; '));
    }
    const finalCount = await db.prepare('SELECT COUNT(*) AS count FROM ' + quotedTable).first();
    if (Number(finalCount?.count) !== 10) throw new Error('Concurrent write count mismatch: expected 10, got ' + finalCount?.count);
    console.log('PASS: 10 concurrent writes; final row count = 10');
    console.log('TURSO ADAPTER INTEGRATION: PASS');
  } finally {
    if (created) await client.execute('DROP TABLE IF EXISTS ' + quotedTable);
    client.close();
  }
}

main().catch((error) => {
  console.error('TURSO ADAPTER INTEGRATION: FAIL', error?.message || error);
  process.exitCode = 1;
});
