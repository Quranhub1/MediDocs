import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("./worker.js", import.meta.url), "utf8");
const workerModule = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
const worker = workerModule.default;

function setup(overrides = {}) {
  const row = {
    object_key: "documents/public/handbook.pdf",
    provider: "cloudflare-r2",
    bucket_id: "r2-main",
    size_bytes: 7,
    content_type: "application/pdf",
    etag: '"asset-etag"',
    updated_at: "2026-12-28T12:00:00.000Z",
    visibility: "public",
    state: "ready",
    bucket_enabled: 1,
    account_status: "active",
    bucket_name: "medidocs-files",
    endpoint: null,
    region: null,
    credential_ciphertext: null,
    credential_iv: null,
    ...overrides
  };
  let lookups = 0;
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              lookups++;
              if (!sql.includes("visibility='public'")) return null;
              if (args[0] !== row.object_key || args[1] !== row.updated_at) return null;
              return row.visibility === "public" && row.state === "ready" && row.bucket_enabled === 1 && row.account_status === "active" ? row : null;
            }
          };
        }
      };
    }
  };
  let reads = 0;
  const r2 = {
    async get(key) {
      reads++;
      if (key !== row.object_key) return null;
      const response = new Response("medidoc", { headers: { "content-type": row.content_type } });
      return {
        body: response.body,
        size: 7,
        httpEtag: row.etag,
        range: null,
        writeHttpMetadata(headers) { headers.set("content-type", row.content_type); }
      };
    },
    async head() { return { size: 7, httpEtag: row.etag }; }
  };
  const entries = new Map();
  let cacheMatches = 0;
  globalThis.caches = {
    default: {
      async match(request) {
        cacheMatches++;
        return entries.get(request.url)?.clone() || undefined;
      },
      async put(request, response) {
        entries.set(request.url, response.clone());
      }
    }
  };
  return {
    env: { MEDIDOCS_STORAGE_DB: db, MEDIDOCS_R2: r2 },
    row,
    stats: () => ({ reads, lookups, cacheMatches, cacheEntries: entries.size })
  };
}

const assetUrl = "https://medidocs-storage-gateway.kaigwaakram123.workers.dev/v2/public-assets?key=documents%2Fpublic%2Fhandbook.pdf&v=2026-12-28T12%3A00%3A00.000Z";

test("public assets are delivered anonymously and cached after D1 visibility validation", async () => {
  const { env, stats } = setup();
  const first = await worker.fetch(new Request(assetUrl), env);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("cache-control"), "public, max-age=60, s-maxage=300");
  assert.equal(first.headers.get("access-control-allow-origin"), "*");
  assert.equal(first.headers.get("x-medidocs-cache"), "MISS");
  assert.equal(await first.text(), "medidoc");

  const second = await worker.fetch(new Request(assetUrl), env);
  assert.equal(second.status, 200);
  assert.equal(second.headers.get("x-medidocs-cache"), "HIT");
  assert.equal(await second.text(), "medidoc");
  assert.deepEqual(stats(), { reads: 1, lookups: 2, cacheMatches: 1, cacheEntries: 1 });
});

test("private assets are denied before the edge cache is consulted", async () => {
  const { env, row, stats } = setup();
  row.visibility = "private";
  const response = await worker.fetch(new Request(assetUrl), env);
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error, "Public asset not found.");
  assert.deepEqual(stats(), { reads: 0, lookups: 1, cacheMatches: 0, cacheEntries: 0 });
});

test("stale version URLs stop resolving after an object update", async () => {
  const { env, row, stats } = setup();
  row.updated_at = "2026-12-28T12:01:00.000Z";
  const response = await worker.fetch(new Request(assetUrl), env);
  assert.equal(response.status, 404);
  assert.equal(stats().cacheMatches, 0);
});

test("unsupported methods are rejected", async () => {
  const { env } = setup();
  const response = await worker.fetch(new Request(assetUrl, { method: "PUT" }), env);
  assert.equal(response.status, 405);
});

test("range requests bypass the shared edge cache", async () => {
  const { env, stats } = setup();
  const response = await worker.fetch(new Request(assetUrl, { headers: { range: "bytes=0-2" } }), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-medidocs-cache"), "BYPASS");
  assert.equal(stats().cacheEntries, 0);
  assert.equal(stats().reads, 1);
});

test("paused accounts and disabled buckets cannot serve public CDN assets", async () => {
  for (const change of [{ account_status: "paused" }, { bucket_enabled: 0 }]) {
    const { env, row, stats } = setup();
    Object.assign(row, change);
    const response = await worker.fetch(new Request(assetUrl), env);
    assert.equal(response.status, 404);
    assert.equal(stats().cacheMatches, 0);
  }
});
