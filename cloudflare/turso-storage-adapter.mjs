const toRow = (result) => {
  if (!result || !Array.isArray(result.rows) || result.rows.length === 0) return null;
  const columns = Array.isArray(result.columns) ? result.columns : [];
  const source = result.rows[0];
  return Object.fromEntries(columns.map((column, index) => [column, source[index]]));
};

const toRows = (result) => {
  if (!result || !Array.isArray(result.rows)) return [];
  const columns = Array.isArray(result.columns) ? result.columns : [];
  return result.rows.map((source) => Object.fromEntries(columns.map((column, index) => [column, source[index]])));
};

const toMeta = (result) => ({
  changes: Number(result?.rowsAffected || 0),
  last_row_id: result?.lastInsertRowid == null ? null : Number(result.lastInsertRowid)
});

const toResult = (result) => ({ success: true, meta: toMeta(result), results: toRows(result) });

/**
 * Storage-ledger query facade backed exclusively by the Turso/libSQL client.
 * It has no D1 binding, client, or fallback path.
 */
export function createTursoStorageAdapter(client) {
  if (!client || typeof client.execute !== "function" || typeof client.batch !== "function") {
    throw new TypeError("A valid Turso/libSQL client is required.");
  }

  const makeStatement = (sql, args = []) => ({
    sql,
    args,
    bind(...values) { return makeStatement(sql, values); },
    async first(columnName) {
      const row = toRow(await client.execute({ sql, args }));
      if (columnName === undefined) return row;
      return row ? (row[columnName] ?? null) : null;
    },
    async all() { return toResult(await client.execute({ sql, args })); },
    async run() {
      const result = await client.execute({ sql, args });
      return { success: true, meta: toMeta(result) };
    }
  });

  return {
    prepare(sql) {
      if (typeof sql !== "string" || !sql.trim()) throw new TypeError("SQL statement must be non-empty.");
      return makeStatement(sql);
    },
    async batch(statements) {
      if (!Array.isArray(statements) || statements.length === 0) throw new TypeError("A non-empty Turso statement batch is required.");
      const inputs = statements.map((statement) => {
        if (!statement || typeof statement.sql !== "string" || !Array.isArray(statement.args)) {
          throw new TypeError("Batch entries must be prepared Turso statements.");
        }
        return { sql: statement.sql, args: statement.args };
      });
      return (await client.batch(inputs, "write")).map(toResult);
    }
  };
}
