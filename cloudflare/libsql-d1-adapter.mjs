const toRow = (result) => {
  if (!result || !Array.isArray(result.rows) || result.rows.length === 0) return null;
  const columns = Array.isArray(result.columns) ? result.columns : [];
  const source = result.rows[0];
  const row = {};
  for (let index = 0; index < columns.length; index += 1) {
    row[columns[index]] = source[index];
  }
  return row;
};

const toRows = (result) => {
  if (!result || !Array.isArray(result.rows)) return [];
  const columns = Array.isArray(result.columns) ? result.columns : [];
  return result.rows.map((source) => {
    const row = {};
    for (let index = 0; index < columns.length; index += 1) {
      row[columns[index]] = source[index];
    }
    return row;
  });
};

const toMeta = (result) => ({
  changes: Number(result?.rowsAffected || 0),
  last_row_id: result?.lastInsertRowid == null ? null : Number(result.lastInsertRowid)
});

const toD1Result = (result) => ({
  success: true,
  meta: toMeta(result),
  results: toRows(result)
});

/**
 * Adapts the subset of Cloudflare D1's prepared-statement API used by
 * storage-gateway-worker.js to the libSQL client.
 *
 * D1 batch() is an atomic transaction. libSQL Client.batch(..., "write")
 * provides the same all-or-nothing transaction boundary.
 */
export function createD1Adapter(client) {
  if (!client || typeof client.execute !== "function" || typeof client.batch !== "function") {
    throw new TypeError("A compatible libSQL client is required.");
  }

  const makeStatement = (sql, args = []) => ({
    sql,
    args,
    bind(...values) {
      return makeStatement(sql, values);
    },
    async first(columnName) {
      const row = toRow(await client.execute({ sql, args }));
      if (columnName === undefined) return row;
      return row ? (row[columnName] ?? null) : null;
    },
    async all() {
      return toD1Result(await client.execute({ sql, args }));
    },
    async run() {
      const result = await client.execute({ sql, args });
      return { success: true, meta: toMeta(result) };
    }
  });

  return {
    prepare(sql) {
      if (typeof sql !== "string" || !sql.trim()) {
        throw new TypeError("SQL statement must be a non-empty string.");
      }
      return makeStatement(sql);
    },
    async batch(statements) {
      if (!Array.isArray(statements) || statements.length === 0) {
        throw new TypeError("A non-empty statement array is required.");
      }
      const inputs = statements.map((statement) => {
        if (!statement || typeof statement.sql !== "string" || !Array.isArray(statement.args)) {
          throw new TypeError("Batch entries must be statements created by prepare().bind().");
        }
        return { sql: statement.sql, args: statement.args };
      });
      const results = await client.batch(inputs, "write");
      return results.map(toD1Result);
    }
  };
}
