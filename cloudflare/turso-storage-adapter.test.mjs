import test from "node:test";
import assert from "node:assert/strict";
import { createTursoStorageAdapter } from "./turso-storage-adapter.mjs";

function fakeClient({ executeResult, batchResults } = {}) {
  const calls = [];
  return {
    calls,
    async execute(statement) {
      calls.push({ type: "execute", statement });
      return executeResult || { columns: ["id", "value"], rows: [[7, "sample"]], rowsAffected: 1, lastInsertRowid: 7n };
    },
    async batch(statements, mode) {
      calls.push({ type: "batch", statements, mode });
      return batchResults || statements.map(() => ({ columns: [], rows: [], rowsAffected: 1, lastInsertRowid: 0n }));
    }
  };
}

test("first() returns the first row as a plain object and null when empty", async () => {
  const client = fakeClient();
  const db = createTursoStorageAdapter(client);
  assert.deepEqual(await db.prepare("SELECT id, value FROM sample WHERE id = ?").bind(7).first(), { id: 7, value: "sample" });
  assert.equal(await db.prepare("SELECT value FROM sample WHERE id = ?").bind(8).first("value"), "sample");

  const empty = createTursoStorageAdapter(fakeClient({ executeResult: { columns: ["id"], rows: [], rowsAffected: 0 } }));
  assert.equal(await empty.prepare("SELECT id FROM sample").first(), null);
});

test("all() returns Turso-backed results and metadata", async () => {
  const client = fakeClient({ executeResult: { columns: ["id", "value"], rows: [[1, "a"], [2, "b"]], rowsAffected: 0 } });
  const result = await createTursoStorageAdapter(client).prepare("SELECT id, value FROM sample").all();
  assert.equal(result.success, true);
  assert.deepEqual(result.results, [{ id: 1, value: "a" }, { id: 2, value: "b" }]);
  assert.equal(result.meta.changes, 0);
});

test("run() maps write metadata to the Turso result shape", async () => {
  const client = fakeClient({ executeResult: { columns: [], rows: [], rowsAffected: 3, lastInsertRowid: 42n } });
  const result = await createTursoStorageAdapter(client).prepare("DELETE FROM sample").run();
  assert.deepEqual(result, { success: true, meta: { changes: 3, last_row_id: 42 } });
});

test("batch() uses one atomic write transaction and preserves result ordering", async () => {
  const client = fakeClient();
  const db = createTursoStorageAdapter(client);
  const statements = [
    db.prepare("INSERT INTO sample(id) VALUES (?)").bind(1),
    db.prepare("UPDATE sample SET id = ? WHERE id = ?").bind(2, 1)
  ];
  const results = await db.batch(statements);
  const call = client.calls[0];
  assert.equal(call.type, "batch");
  assert.equal(call.mode, "write");
  assert.deepEqual(call.statements, [
    { sql: "INSERT INTO sample(id) VALUES (?)", args: [1] },
    { sql: "UPDATE sample SET id = ? WHERE id = ?", args: [2, 1] }
  ]);
  assert.equal(results.length, 2);
  assert.equal(results[0].meta.changes, 1);
  assert.equal(results[1].meta.changes, 1);
});

test("prepare() and batch() reject invalid inputs before calling libSQL", async () => {
  assert.throws(() => createTursoStorageAdapter(null), /valid Turso\/libSQL client/);
  const client = fakeClient();
  const db = createTursoStorageAdapter(client);
  assert.throws(() => db.prepare("  "), /non-empty string/);
  assert.throws(() => db.prepare(null), /non-empty string/);
  await assert.rejects(() => db.batch([]), /non-empty Turso statement batch/);
  await assert.rejects(() => db.batch([{ sql: "SELECT 1", args: null }]), /prepared Turso statements/);
  assert.equal(client.calls.length, 0);
});

test("first(column) returns null for an absent row or absent/null column", async () => {
  const empty = createTursoStorageAdapter(fakeClient({ executeResult: { columns: ["value"], rows: [], rowsAffected: 0 } }));
  assert.equal(await empty.prepare("SELECT value FROM sample").first("value"), null);

  const populated = createTursoStorageAdapter(fakeClient({ executeResult: { columns: ["value"], rows: [[null]], rowsAffected: 0 } }));
  assert.equal(await populated.prepare("SELECT value FROM sample").first("value"), null);
  assert.equal(await populated.prepare("SELECT value FROM sample").first("missing"), null);
});

test("metadata defaults safely when libSQL omits write metadata", async () => {
  const client = fakeClient({ executeResult: { columns: [], rows: [] } });
  const result = await createTursoStorageAdapter(client).prepare("UPDATE sample SET value = 'x'").run();
  assert.deepEqual(result, { success: true, meta: { changes: 0, last_row_id: null } });
});

test("batch() propagates a rejected libSQL transaction without returning partial results", async () => {
  const failure = new Error("transaction aborted");
  const calls = [];
  const client = {
    async execute() { throw new Error("execute must not be used"); },
    async batch(statements, mode) {
      calls.push({ statements, mode });
      throw failure;
    }
  };
  const db = createTursoStorageAdapter(client);
  const statements = [
    db.prepare("INSERT INTO sample(id) VALUES (?)").bind(1),
    db.prepare("INSERT INTO sample(id) VALUES (?)").bind(1)
  ];
  await assert.rejects(() => db.batch(statements), (error) => error === failure);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].mode, "write");
  assert.equal(calls[0].statements.length, 2);
});
