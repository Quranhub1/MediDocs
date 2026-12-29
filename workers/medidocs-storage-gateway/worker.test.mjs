import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("./worker.js", import.meta.url), "utf8");
const workerModule = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
const worker = workerModule.default;
const { validS3Endpoint, isVersionedS3Provider, s3CompatibleFetch, verifyAccount, providerInventoryPage, rotateAccountCredentials } = workerModule;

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
            sql,
            args,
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
  assert.deepEqual(stats(), { reads: 1, lookups: 2, cacheMatches: 2, cacheEntries: 1 });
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

test("pre-provider overwrite failure restores the prior version and releases its reservation atomically", async () => {
  const priorVersion = "2026-12-28T11:00:00.000Z";
  const key = "documents/public/handbook.pdf";
  let restoredVersion = null;
  let rollbackStatements = [];
  const existing = { id:"object-1",provider:"cloudflare-r2",account_id:"account-1",bucket_id:"r2-main",size_bytes:7,state:"ready",updated_at:priorVersion };
  const bucket = { id:"r2-main",provider:"cloudflare-r2",account_id:"account-1",bucket_name:"medidocs-files",enabled:1 };
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            sql,args,
            async first() {
              if(sql.includes("SELECT id,provider,account_id,bucket_id,size_bytes,state,updated_at")) return existing;
              return null;
            },
            async all() { return sql.includes("FROM medidocs_storage_buckets b")?{results:[bucket]}:{results:[]}; },
            async run() { return {meta:{changes:1}}; }
          };
        }
      };
    },
    async batch(statements) {
      if(statements[0].sql.includes("SET state='pending'")) return [{meta:{changes:1}},{meta:{changes:1}}];
      rollbackStatements=statements;
      restoredVersion=statements[0].args[0];
      return [{meta:{changes:1}},{meta:{changes:1}},{meta:{changes:1}}];
    }
  };
  const env = { MEDIDOCS_STORAGE_SECRET:"test-secret",MEDIDOCS_STORAGE_DB:db };
  const response = await worker.fetch(new Request(
    "https://gateway.invalid/v2/object?key="+encodeURIComponent(key)+"&visibility=public",
    {method:"PUT",headers:{authorization:"Bearer test-secret","content-type":"application/pdf"},body:"replacement"}
  ),env);
  assert.equal(response.status,507);
  assert.equal(restoredVersion,priorVersion);
  assert.equal(rollbackStatements.length,3);
  assert.match(rollbackStatements[0].sql,/state='pending'/);
  assert.match(rollbackStatements[1].sql,/changes\(\)=1/);
  assert.match(rollbackStatements[2].sql,/changes\(\)=1/);
});

test("ambiguous R2 upload failure keeps object pending and retains capacity reservation", async () => {
  const priorVersion = "2026-12-28T11:00:00.000Z";
  const key = "documents/public/handbook.pdf";
  let objectState = "ready";
  let restored = false;
  let reservationReleased = false;
  const existing = {
    id: "object-1",
    provider: "cloudflare-r2",
    account_id: "account-1",
    bucket_id: "r2-main",
    size_bytes: 7,
    state: "ready",
    updated_at: priorVersion
  };
  const bucket = {
    id: "r2-main",
    provider: "cloudflare-r2",
    account_id: "account-1",
    bucket_id: "r2-main",
    bucket_name: "medidocs-files",
    enabled: 1
  };
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            sql,
            args,
            async first() {
              if (sql.includes("SELECT id,provider,account_id,bucket_id,size_bytes,state,updated_at")) return existing;
              if (sql.includes("RETURNING id") && sql.includes("reserved_bytes")) return { id: bucket.id };
              return null;
            },
            async all() {
              if (sql.includes("FROM medidocs_storage_buckets b")) return { results: [bucket] };
              return { results: [] };
            },
            async run() {
              if (sql.includes("SET state='pending'")) objectState = "pending";
              if (sql.includes("SET state='ready',updated_at=?")) { objectState = "ready"; restored = true; }
              if (sql.includes("reserved_bytes=MAX(0,reserved_bytes-?")) reservationReleased = true;
              return { meta: { changes: 1 } };
            }
          };
        }
      };
    },
    async batch(statements) {
      assert.match(statements[0].sql,/SET state='pending'/);
      assert.match(statements[1].sql,/reserved_bytes=reserved_bytes\+\?/);
      objectState="pending";
      return [{meta:{changes:1}},{meta:{changes:1}}];
    }
  };
  const env = {
    MEDIDOCS_STORAGE_SECRET: "test-secret",
    MEDIDOCS_STORAGE_DB: db,
    MEDIDOCS_R2: { async put() { throw new Error("simulated connection reset after request dispatch"); } }
  };
  const response = await worker.fetch(new Request(
    "https://gateway.invalid/v2/object?key=" + encodeURIComponent(key) + "&visibility=public",
    { method: "PUT", headers: { authorization: "Bearer test-secret", "content-type": "application/pdf" }, body: "replacement" }
  ), env);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).reconciliationRequired, true);
  assert.equal(objectState, "pending");
  assert.equal(restored, false);
  assert.equal(reservationReleased, false);
});


test("new upload does not call the provider when the atomic D1 reservation loses a capacity race", async () => {
  let providerCalls=0;
  let batchStatements=[];
  let selectionSql="";
  const bucket={id:"r2-main",provider:"cloudflare-r2",account_id:"account-1",bucket_name:"medidocs-files",enabled:1};
  const db={
    prepare(sql) {
      return {
        bind(...args) {
          return {
            sql,
            args,
            async first() { return null; },
            async all() {
              if(sql.includes("FROM medidocs_storage_buckets b")) { selectionSql=sql; return {results:[bucket]}; }
              return {results:[]};
            }
          };
        }
      };
    },
    async batch(statements) {
      batchStatements=statements;
      return [{meta:{changes:0}},{meta:{changes:0}}];
    }
  };
  const env={MEDIDOCS_STORAGE_SECRET:"test-secret",MEDIDOCS_STORAGE_DB:db,MEDIDOCS_R2:{async put(){providerCalls++;return {size:11};}}};
  const response=await worker.fetch(new Request("https://gateway.invalid/v2/object?key=documents/new-race.pdf",{
    method:"PUT",headers:{authorization:"Bearer test-secret","content-type":"application/pdf"},body:"replacement"
  }),env);
  assert.equal(response.status,507);
  assert.equal(providerCalls,0);
  assert.match(selectionSql,/inventory_status='verified'/);
  assert.match(batchStatements[0].sql,/inventory_status='verified'/);
  assert.match(batchStatements[0].sql,/inventory_status='verified'/);
  assert.match(batchStatements[0].sql,/WHERE EXISTS/);
  assert.match(batchStatements[1].sql,/changes\(\)=1/);
});

test("ambiguous D1 reservation response never starts a provider upload", async () => {
  let providerCalls=0;
  let committed=false;
  const bucket={id:"r2-main",provider:"cloudflare-r2",account_id:"account-1",bucket_name:"medidocs-files",enabled:1};
  const db={
    prepare(sql) {
      return {
        bind(...args) {
          return {
            sql,
            args,
            async first() { return sql.includes("SELECT state FROM medidocs_storage_objects")&&committed?{state:"pending"}:null; },
            async all() { return sql.includes("FROM medidocs_storage_buckets b")?{results:[bucket]}:{results:[]}; }
          };
        }
      };
    },
    async batch() { committed=true; throw new Error("simulated lost D1 batch response"); }
  };
  const env={MEDIDOCS_STORAGE_SECRET:"test-secret",MEDIDOCS_STORAGE_DB:db,MEDIDOCS_R2:{async put(){providerCalls++;return {size:11};}}};
  const response=await worker.fetch(new Request("https://gateway.invalid/v2/object?key=documents/new-ambiguous-d1.pdf",{
    method:"PUT",headers:{authorization:"Bearer test-secret","content-type":"application/pdf"},body:"replacement"
  }),env);
  assert.equal(response.status,503);
  assert.equal((await response.json()).reconciliationRequired,true);
  assert.equal(providerCalls,0);
});

test("admin reconciliation finalizes a provider object that matches pending metadata", async () => {
  const priorVersion = "2026-12-28T10:00:00.000Z";
  const pending = {
    id: "pending-1",
    object_key: "documents/public/reconciled.pdf",
    provider: "cloudflare-r2",
    account_id: "account-1",
    bucket_id: "r2-main",
    size_bytes: 7,
    pending_size_bytes: 11,
    pending_content_type: "application/pdf",
    pending_visibility: "public",
    pending_reserved_bytes: 4,
    pending_previous_updated_at: priorVersion,
    state: "pending",
    bucket_name: "medidocs-files"
  };
  const batches = [];
  const db = {
    prepare(sql) {
      return {
        sql,
        bind(...args) {
          return { sql, args, async first() { return sql.includes("WHERE o.id=? AND o.state='pending'") ? pending : null; } };
        }
      };
    },
    async batch(statements) {
      batches.push(statements);
      return [{meta:{changes:1}},{meta:{changes:1}},{meta:{changes:1}}];
    }
  };
  const env = {
    MEDIDOCS_STORAGE_SECRET: "test-secret",
    MEDIDOCS_STORAGE_DB: db,
    MEDIDOCS_R2: { async head(key) { assert.equal(key,pending.object_key); return { size: 11, httpEtag: '"new-etag"' }; } }
  };
  const response = await worker.fetch(new Request("https://gateway.invalid/v1/admin/reconciliation", {
    method: "POST",
    headers: { authorization: "Bearer test-secret", "content-type": "application/json" },
    body: JSON.stringify({ objectId: "pending-1", action: "finalize" })
  }), env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).action, "finalized");
  assert.equal(batches.length, 1);
  assert.match(batches[0][0].sql, /pending_size_bytes=NULL/);
  assert.match(batches[0][1].sql, /reserved_bytes=MAX\(0,reserved_bytes-\?\)/);
});

test("admin reconciliation reports a concurrent state change instead of false success", async () => {
  const pending = {
    id:"pending-race",object_key:"documents/public/race.pdf",provider:"cloudflare-r2",
    account_id:"account-1",bucket_id:"r2-main",size_bytes:7,pending_size_bytes:11,
    pending_content_type:"application/pdf",pending_visibility:"public",pending_reserved_bytes:4,
    pending_previous_updated_at:"2026-12-28T10:00:00.000Z",state:"pending"
  };
  let statements=[];
  const db={
    prepare(sql) {
      return {bind(...args){return {sql,args,async first(){return sql.includes("WHERE o.id=? AND o.state='pending'")?pending:null;}};}};
    },
    async batch(batchStatements) {
      statements=batchStatements;
      return [{meta:{changes:0}},{meta:{changes:0}},{meta:{changes:0}}];
    }
  };
  const env={MEDIDOCS_STORAGE_SECRET:"test-secret",MEDIDOCS_STORAGE_DB:db,MEDIDOCS_R2:{async head(){return {size:11};}}};
  const response=await worker.fetch(new Request("https://gateway.invalid/v1/admin/reconciliation",{
    method:"POST",headers:{authorization:"Bearer test-secret","content-type":"application/json"},
    body:JSON.stringify({objectId:"pending-race",action:"finalize"})
  }),env);
  assert.equal(response.status,409);
  assert.match((await response.json()).error,/changed during reconciliation/);
  assert.match(statements[0].sql,/EXISTS/);
  assert.match(statements[1].sql,/changes\(\)=1/);
});

test("admin reconciliation refuses same-size overwrite finalization without explicit confirmation", async () => {
  const pending = {
    id: "pending-2", object_key: "documents/public/same-size.pdf", provider: "cloudflare-r2",
    account_id: "account-1", bucket_id: "r2-main", size_bytes: 11, pending_size_bytes: 11,
    pending_content_type: "application/pdf", pending_visibility: "public", pending_reserved_bytes: 0,
    pending_previous_updated_at: "2026-12-28T10:00:00.000Z", state: "pending"
  };
  const db = {
    prepare(sql) { return { bind() { return { async first() { return pending; } }; } }; },
    async batch() { throw new Error("same-size ambiguity must not be finalized automatically"); }
  };
  const env = { MEDIDOCS_STORAGE_SECRET: "test-secret", MEDIDOCS_STORAGE_DB: db, MEDIDOCS_R2: { async head() { return { size: 11 }; } } };
  const response = await worker.fetch(new Request("https://gateway.invalid/v1/admin/reconciliation", {
    method: "POST", headers: { authorization: "Bearer test-secret", "content-type": "application/json" },
    body: JSON.stringify({ objectId: "pending-2", action: "finalize" })
  }), env);
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /Same-size overwrite/);
});


test("successful B2 upload persists the returned provider version ID atomically", async () => {
  const bucket={id:"b2-primary-bucket",provider:"backblaze-b2",account_id:"account-b2",bucket_name:"medidocs-archive",endpoint:"https://s3.us-east-005.backblazeb2.com",region:"us-east-005",enabled:1,credential_ciphertext:null,credential_iv:null};
  const batches=[];
  const db={
    prepare(sql){return {sql,bind(...args){return {sql,args,async first(){return null;},async all(){return sql.includes("FROM medidocs_storage_buckets b")?{results:[bucket]}:{results:[]};},async run(){return {meta:{changes:1}};}};}};},
    async batch(items){batches.push(items);return items.map(()=>({meta:{changes:1}}));}
  };
  const env={MEDIDOCS_STORAGE_SECRET:"test-secret",MEDIDOCS_STORAGE_DB:db,B2_KEY_ID:"test-key-id",B2_APPLICATION_KEY:"test-application-key"};
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async()=>new Response(null,{status:200,headers:{etag:'"abc123"',"x-amz-version-id":"b2-version-456"}});
  try {
    const response=await worker.fetch(new Request("https://gateway.test/v2/object?key="+encodeURIComponent("documents/new-versioned-upload.pdf"),{method:"PUT",headers:{authorization:"Bearer test-secret","content-type":"application/pdf"},body:"new bytes"}),env);
    const data=await response.json();
    assert.equal(response.status,201,JSON.stringify(data));
    assert.equal(data.providerVersionId,"b2-version-456");
    assert.equal(batches.length,2);
    assert.equal(batches[1].length,4);
    assert.match(batches[1][3].sql,/INSERT INTO medidocs_storage_object_versions/);
    assert.equal(batches[1][3].args[4],"b2-version-456");
  } finally { globalThis.fetch=originalFetch; }
});


test("ambiguous B2 PUT network failure keeps the new object pending and retains its reservation", async () => {
  const bucket = {
    id: "b2-primary-bucket",
    provider: "backblaze-b2",
    account_id: "b2-primary-account",
    bucket_name: "medidocs-archive",
    endpoint: "https://s3.us-east-005.backblazeb2.com",
    region: "us-east-005",
    enabled: 1,
    credential_ciphertext: null,
    credential_iv: null
  };
  let objectState = "missing";
  let reservationReleased = false;
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            sql,
            args,
            async first() {
              if (sql.includes("SELECT id,provider,account_id,bucket_id,size_bytes,state,updated_at")) return null;
              if (sql.includes("RETURNING id") && sql.includes("reserved_bytes")) return { id: bucket.id };
              return null;
            },
            async all() {
              if (sql.includes("FROM medidocs_storage_buckets b")) return { results: [bucket] };
              return { results: [] };
            },
            async run() {
              if (sql.includes("INSERT INTO medidocs_storage_objects")) objectState = "pending";
              if (sql.includes("DELETE FROM medidocs_storage_objects")) objectState = "deleted";
              if (sql.includes("SET state='ready'")) objectState = "ready";
              if (sql.includes("reserved_bytes=MAX(0,reserved_bytes-?")) reservationReleased = true;
              return { meta: { changes: 1 } };
            }
          };
        }
      };
    },
    async batch(statements) {
      assert.match(statements[0].sql,/INSERT INTO medidocs_storage_objects/);
      assert.match(statements[0].sql,/WHERE EXISTS/);
      assert.match(statements[1].sql,/reserved_bytes=reserved_bytes\+\?/);
      objectState="pending";
      return [{meta:{changes:1}},{meta:{changes:1}}];
    }
  };
  const env = {
    MEDIDOCS_STORAGE_SECRET: "test-secret",
    MEDIDOCS_STORAGE_DB: db,
    B2_KEY_ID: "test-key-id",
    B2_APPLICATION_KEY: "test-application-key"
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("simulated B2 connection reset after dispatch"); };
  try {
    const response = await worker.fetch(new Request(
      "https://gateway.invalid/v2/object?key=" + encodeURIComponent("documents/new-b2-object.pdf"),
      { method: "PUT", headers: { authorization: "Bearer test-secret", "content-type": "application/pdf" }, body: "replacement bytes" }
    ), env);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).reconciliationRequired, true);
    assert.equal(objectState, "pending");
    assert.equal(reservationReleased, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("public asset delivery bypasses a failing edge cache lookup", async () => {
  const { env, stats } = setup();
  globalThis.caches.default.match = async () => { throw new Error("simulated cache lookup failure"); };
  const response = await worker.fetch(new Request(assetUrl), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-medidocs-cache"), "BYPASS");
  assert.equal(await response.text(), "medidoc");
  assert.equal(stats().reads, 1);
  assert.equal(stats().cacheEntries, 0);
});

test("public asset delivery succeeds when edge cache storage fails", async () => {
  const { env, stats } = setup();
  globalThis.caches.default.put = async () => { throw new Error("simulated cache write failure"); };
  const response = await worker.fetch(new Request(assetUrl), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-medidocs-cache"), "BYPASS");
  assert.equal(await response.text(), "medidoc");
  assert.equal(stats().reads, 1);
  assert.equal(stats().cacheEntries, 0);
});


test("new storage account and registration audit event commit atomically while account remains paused", async () => {
  let batchStatements = [];
  const db = {
    prepare(sql) {
      return {
        bind(...args) { return { sql, args }; }
      };
    },
    async batch(statements) {
      batchStatements = statements;
      return statements.map(() => ({ success: true }));
    }
  };
  const env = {
    MEDIDOCS_STORAGE_SECRET: "test-secret",
    MEDIDOCS_STORAGE_DB: db
  };
  const response = await worker.fetch(new Request("https://gateway.invalid/v1/admin/accounts", {
    method: "POST",
    headers: {
      authorization: "Bearer test-secret",
      "content-type": "application/json"
    },
    body: JSON.stringify({
      provider: "cloudflare-r2",
      label: "Primary R2",
      bucketName: "medidocs-files",
      capacityBytes: 1000000
    })
  }), env);
  assert.equal(response.status, 201);
  const payload = await response.json();
  assert.equal(payload.account.status, "paused");
  assert.equal(batchStatements.length, 3);
  assert.match(batchStatements[0].sql, /INSERT INTO medidocs_storage_accounts/);
  assert.match(batchStatements[1].sql, /INSERT INTO medidocs_storage_buckets/);
  assert.match(batchStatements[2].sql, /INSERT INTO medidocs_storage_events/);
});


test("Backblaze account registration accepts the confirmed 10 GB allocation and keeps credentials encrypted", async () => {
  let batchStatements = [];
  const db = {
    prepare(sql) {
      return { bind(...args) { return { sql, args }; } };
    },
    async batch(statements) {
      batchStatements = statements;
      return statements.map(() => ({ success: true }));
    }
  };
  const env = {
    MEDIDOCS_STORAGE_SECRET: "test-secret",
    MEDIDOCS_STORAGE_VAULT_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    MEDIDOCS_STORAGE_DB: db
  };
  const response = await worker.fetch(new Request("https://gateway.invalid/v1/admin/accounts", {
    method: "POST",
    headers: {
      authorization: "Bearer test-secret",
      "content-type": "application/json"
    },
    body: JSON.stringify({
      provider: "backblaze-b2",
      label: "MediDocs B2 10 GB",
      accountEmail: "storage@example.test",
      bucketName: "medidocs2",
      endpoint: "https://s3.us-east-005.backblazeb2.com",
      region: "us-east-005",
      keyId: "test-key-id",
      applicationKey: "test-application-key",
      capacityBytes: 10000000000
    })
  }), env);
  assert.equal(response.status, 201);
  const payload = await response.json();
  assert.equal(payload.account.status, "paused");
  assert.equal(payload.bucket.capacityBytes, 10000000000);
  assert.equal(batchStatements.length, 3);
  assert.notEqual(batchStatements[0].args[4], "test-application-key");
  assert.notEqual(batchStatements[0].args[5], "test-application-key");
  assert.equal(batchStatements[1].args[5], 10000000000);
});

function inventorySetup(providerObjects, ledger={count:1,bytes:7,pending:0}) {
  const bucket={id:"r2-main",account_id:"account-1",provider:"cloudflare-r2",bucket_name:"medidocs-files",enabled:1,capacity_bytes:9500000000,used_bytes:7,reserved_bytes:0,inventory_scan_id:null,inventory_scan_cursor:null,inventory_scan_object_count:0,inventory_scan_bytes:0,account_status:"active"};
  const statements=[];
  const db={
    prepare(sql) {
      return {sql,bind(...args) { return {
        sql,args,
        async first() {
          if(sql.includes("SELECT b.*")) return {...bucket};
          if(sql.includes("SELECT COUNT(*) AS count FROM medidocs_storage_objects")) return {count:0};
          if(sql.includes("SELECT COUNT(*) AS object_count")) return {object_count:ledger.count,bytes:ledger.bytes,pending_count:ledger.pending};
          return null;
        },
        async run() {
          statements.push({sql,args});
          if(sql.includes("UPDATE medidocs_storage_buckets SET inventory_status='pending'")) {
            bucket.inventory_scan_id=args[0];
            bucket.inventory_scan_cursor=null;
            bucket.inventory_scan_object_count=0;
            bucket.inventory_scan_bytes=0;
          } else if(sql.includes("UPDATE medidocs_storage_buckets SET inventory_scan_cursor=?")) {
            bucket.inventory_scan_cursor=args[0];
            bucket.inventory_scan_object_count=args[1];
            bucket.inventory_scan_bytes=args[2];
          }
          return {meta:{changes:1}};
        }
      }; }};
    },
    async batch(items) { statements.push(...items); for(const item of items) if(item.sql.includes("UPDATE medidocs_storage_buckets SET inventory_scan_cursor=?")) { bucket.inventory_scan_cursor=item.args[0]; bucket.inventory_scan_object_count=item.args[1]; bucket.inventory_scan_bytes=item.args[2]; } return items.map(()=>({meta:{changes:1}})); }
  };
  let listCalls=0;
  return {env:{MEDIDOCS_STORAGE_DB:db,MEDIDOCS_STORAGE_SECRET:"test-secret",MEDIDOCS_R2:{async list(){listCalls++;return providerObjects[listCalls-1]||{objects:[],truncated:false};}}},bucket,statements};
}

test("provider inventory verifies an R2 bucket only when the complete listing matches D1", async () => {
  const {env,statements}=inventorySetup([{objects:[{key:"documents/a.pdf",size:7}],truncated:false}]);
  const response=await worker.fetch(new Request("https://gateway.test/v1/admin/inventory",{method:"POST",headers:{authorization:"Bearer test-secret","content-type":"application/json"},body:JSON.stringify({bucketId:"r2-main",action:"start"})}),env);
  const data=await response.json();
  assert.equal(response.status,200);
  assert.equal(data.complete,true);
  assert.equal(data.verified,true);
  assert.deepEqual(data.provider,{objectCount:1,bytes:7});
  assert.deepEqual(data.ledger,{objectCount:1,bytes:7,pendingCount:0});
  assert.match(statements[0].sql,/inventory_status/);
  assert.ok(statements[0].sql.includes("NOT EXISTS (SELECT 1 FROM medidocs_storage_objects WHERE bucket_id=? AND state='pending')"));
  assert.ok(statements[0].sql.includes("NOT EXISTS (SELECT 1 FROM medidocs_storage_object_versions WHERE bucket_id=? AND state='pending_delete')"));
  assert.match(statements[1].sql,/inventory_status=\?/);
  assert.match(statements[2].sql,/INSERT INTO medidocs_storage_events/);
});

test("provider inventory leaves an R2 bucket stale when provider bytes do not match D1", async () => {
  const {env}=inventorySetup([{objects:[{key:"documents/a.pdf",size:7},{key:"legacy/extra.bin",size:5}],truncated:false}]);
  const response=await worker.fetch(new Request("https://gateway.test/v1/admin/inventory",{method:"POST",headers:{authorization:"Bearer test-secret","content-type":"application/json"},body:JSON.stringify({bucketId:"r2-main",action:"start"})}),env);
  const data=await response.json();
  assert.equal(response.status,200);
  assert.equal(data.complete,true);
  assert.equal(data.verified,false);
  assert.equal(data.provider.objectCount,2);
  assert.equal(data.provider.bytes,12);
  assert.match(data.reason,/Inventory mismatch/);
});

test("provider inventory requires authentication", async () => {
  const {env}=inventorySetup([{objects:[{key:"documents/a.pdf",size:7}],truncated:false}]);
  const response=await worker.fetch(new Request("https://gateway.test/v1/admin/inventory",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({bucketId:"r2-main",action:"start"})}),env);
  assert.equal(response.status,401);
});


test("provider inventory resumes paginated R2 scans without double-counting pages", async () => {
  const pages=[
    {objects:[{key:"documents/a.pdf",size:7}],truncated:true,cursor:"r2-next"},
    {objects:[{key:"documents/b.pdf",size:5}],truncated:false}
  ];
  const {env}=inventorySetup(pages,{count:2,bytes:12,pending:0});
  const first=await worker.fetch(new Request("https://gateway.test/v1/admin/inventory",{method:"POST",headers:{authorization:"Bearer test-secret","content-type":"application/json"},body:JSON.stringify({bucketId:"r2-main",action:"start"})}),env);
  const firstData=await first.json();
  assert.equal(firstData.complete,false);
  assert.equal(firstData.totalObjects,1);
  const second=await worker.fetch(new Request("https://gateway.test/v1/admin/inventory",{method:"POST",headers:{authorization:"Bearer test-secret","content-type":"application/json"},body:JSON.stringify({bucketId:"r2-main",action:"continue",scanId:firstData.scanId})}),env);
  const secondData=await second.json();
  assert.equal(secondData.complete,true);
  assert.equal(secondData.verified,true);
  assert.deepEqual(secondData.provider,{objectCount:2,bytes:12});
});


test("Backblaze inventory stages every version page and fails closed on an exact-set mismatch", async () => {
  const bucket={id:"b2-primary-bucket",account_id:"account-b2",provider:"backblaze-b2",bucket_name:"medidocs-archive",endpoint:"https://s3.us-east-005.backblazeb2.com",region:"us-east-005",enabled:1,capacity_bytes:9500000000,used_bytes:12,reserved_bytes:0,inventory_scan_id:null,inventory_scan_cursor:null,inventory_scan_object_count:0,inventory_scan_bytes:0,account_status:"active"};
  const batches=[];
  const db={
    prepare(sql) {
      return {bind(...args) {return {
        sql,args,
        async first() {
          if(sql.includes("SELECT b.*")) return {...bucket};
          if(sql.includes("SELECT COUNT(*) AS count FROM medidocs_storage_objects")) return {count:0};
          if(sql.includes("AS provider_count")) return {provider_count:3,provider_bytes:12,ledger_count:2,ledger_bytes:12,provider_only_or_different:1,ledger_only:0};
          return null;
        },
        async run() {
          if(sql.includes("UPDATE medidocs_storage_buckets SET inventory_status='pending'")) {bucket.inventory_scan_id=args[0];bucket.inventory_scan_cursor=null;bucket.inventory_scan_object_count=0;bucket.inventory_scan_bytes=0;}
          return {meta:{changes:1}};
        }
      };}};
    },
    async batch(items) {
      batches.push(items);
      const cursor=items.find(item=>item.sql.includes("UPDATE medidocs_storage_buckets SET inventory_scan_cursor=?"));
      if(cursor){bucket.inventory_scan_cursor=cursor.args[0];bucket.inventory_scan_object_count=cursor.args[1];bucket.inventory_scan_bytes=cursor.args[2];}
      return items.map(()=>({meta:{changes:1}}));
    }
  };
  const env={MEDIDOCS_STORAGE_DB:db,MEDIDOCS_STORAGE_SECRET:"test-secret",B2_KEY_ID:"test-key-id",B2_APPLICATION_KEY:"test-application-key"};
  const originalFetch=globalThis.fetch;
  const queries=[];
  const xmlPages=[
    "<ListVersionsResult><IsTruncated>true</IsTruncated><Version><Key>documents/a.pdf</Key><VersionId>v1</VersionId><Size>7</Size></Version><NextKeyMarker>documents/a.pdf</NextKeyMarker><NextVersionIdMarker>v1</NextVersionIdMarker></ListVersionsResult>",
    "<ListVersionsResult><IsTruncated>false</IsTruncated><Version><Key>documents/b.pdf</Key><VersionId>v2</VersionId><Size>5</Size></Version><DeleteMarker><Key>documents/a.pdf</Key><VersionId>delete-v3</VersionId><IsLatest>true</IsLatest></DeleteMarker></ListVersionsResult>"
  ];
  globalThis.fetch=async target=>{queries.push(new URL(target).search);return new Response(xmlPages.shift(),{status:200});};
  try {
    const startResponse=await worker.fetch(new Request("https://gateway.test/v1/admin/inventory",{method:"POST",headers:{authorization:"Bearer test-secret","content-type":"application/json"},body:JSON.stringify({bucketId:"b2-primary-bucket",action:"start"})}),env);
    const startData=await startResponse.json();
    assert.equal(startData.complete,false,JSON.stringify(startData));
    assert.ok(batches[0].some(statement=>statement.sql.includes("medidocs_storage_version_inventory")));
    const finishResponse=await worker.fetch(new Request("https://gateway.test/v1/admin/inventory",{method:"POST",headers:{authorization:"Bearer test-secret","content-type":"application/json"},body:JSON.stringify({bucketId:"b2-primary-bucket",action:"continue",scanId:startData.scanId})}),env);
    const finishData=await finishResponse.json();
    assert.equal(finishData.complete,true);
    assert.equal(finishData.verified,false,"provider and durable version ledger differ by exact key/version ID");
    assert.deepEqual(finishData.provider,{objectCount:3,bytes:12});
    assert.match(finishData.reason,/provider-only\/different=1/);
    assert.ok(batches[1].some(statement=>statement.sql.includes("medidocs_storage_version_inventory")));
    assert.ok(batches[1].some(statement=>statement.args.includes("__finalizing__")));
    assert.match(queries[0],/versions=/);
    assert.match(queries[1],/key-marker=/);
    assert.match(queries[1],/version-id-marker=/);
  } finally {
    globalThis.fetch=originalFetch;
  }
});

test("confirmed R2 deletion removes the D1 object and decrements bucket usage atomically", async () => {
  const row={id:"object-delete-1",object_key:"documents/private/remove.pdf",provider:"cloudflare-r2",account_id:"account-1",bucket_id:"r2-main",size_bytes:7,state:"ready",updated_at:"2026-12-28T12:00:00.000Z",account_status:"active"};
  let providerDeletes=0, batchStatements=[];
  const db={
    prepare(sql) {return {bind(...args){return {sql,args,async first(){return sql.includes("SELECT o.*")?row:null;},async run(){return {meta:{changes:1}};}};}};},
    async batch(items){batchStatements=items;return [{meta:{changes:1}},{meta:{changes:1}},{meta:{changes:1}}];}
  };
  const env={MEDIDOCS_STORAGE_DB:db,MEDIDOCS_STORAGE_SECRET:"test-secret",MEDIDOCS_R2:{async delete(){providerDeletes++;}}};
  const response=await worker.fetch(new Request("https://gateway.test/v2/object?key=documents%2Fprivate%2Fremove.pdf",{method:"DELETE",headers:{authorization:"Bearer test-secret"}}),env);
  const data=await response.json();
  assert.equal(response.status,200);
  assert.equal(data.deleted,true);
  assert.equal(providerDeletes,1);
  assert.match(batchStatements[0].sql,/DELETE FROM medidocs_storage_objects/);
  assert.match(batchStatements[1].sql,/used_bytes=MAX\(0,used_bytes-\?\)/);
  assert.equal(batchStatements[2].args[1],"object.deleted");
});

test("ambiguous R2 deletion retains a pending object for reconciliation", async () => {
  const row={id:"object-delete-2",object_key:"documents/private/uncertain.pdf",provider:"cloudflare-r2",account_id:"account-1",bucket_id:"r2-main",size_bytes:9,state:"ready",updated_at:"2026-12-28T12:00:00.000Z",account_status:"active"};
  let batchCalls=0;
  const db={
    prepare(sql){return {bind(){return {async first(){return row;},async run(){return {meta:{changes:1}};}};}};},
    async batch(){batchCalls++;return [];}
  };
  const env={MEDIDOCS_STORAGE_DB:db,MEDIDOCS_STORAGE_SECRET:"test-secret",MEDIDOCS_R2:{async delete(){throw new Error("network timeout");}}};
  const response=await worker.fetch(new Request("https://gateway.test/v2/object?key=documents%2Fprivate%2Funcertain.pdf",{method:"DELETE",headers:{authorization:"Bearer test-secret"}}),env);
  const data=await response.json();
  assert.equal(response.status,503);
  assert.equal(data.reconciliationRequired,true);
  assert.equal(batchCalls,0);
});

test("delete reconciliation finalizes only after provider HEAD confirms the object is absent", async () => {
  const row={id:"object-delete-3",object_key:"documents/private/removed.pdf",provider:"cloudflare-r2",account_id:"account-1",bucket_id:"r2-main",size_bytes:11,state:"pending",pending_operation:"delete",updated_at:"2026-12-28T12:00:00.000Z"};
  let batchStatements=[];
  const db={
    prepare(sql){return {sql,bind(){return {sql,async first(){return row;},async all(){return {results:[row]};}};}};},
    async batch(items){batchStatements=items;return [{meta:{changes:1}},{meta:{changes:1}},{meta:{changes:1}}];}
  };
  const env={MEDIDOCS_STORAGE_DB:db,MEDIDOCS_STORAGE_SECRET:"test-secret",MEDIDOCS_R2:{async head(){return null;}}};
  const response=await worker.fetch(new Request("https://gateway.test/v1/admin/reconciliation",{method:"POST",headers:{authorization:"Bearer test-secret","content-type":"application/json"},body:JSON.stringify({objectId:row.id,action:"finalize"})}),env);
  const data=await response.json();
  assert.equal(response.status,200);
  assert.equal(data.action,"delete_finalized");
  assert.match(batchStatements[0].sql,/DELETE FROM medidocs_storage_objects/);
  assert.match(batchStatements[1].sql,/used_bytes=MAX\(0,used_bytes-\?\)/);
});


test("Backblaze overwrite is blocked until prior object versions can be accounted for", async () => {
  const existing={id:"b2-object",provider:"backblaze-b2",account_id:"account-b2",bucket_id:"b2-primary-bucket",size_bytes:7,state:"ready",updated_at:"2026-12-28T12:00:00.000Z"};
  let providerCalls=0;
  const db={prepare(sql){return {bind(){return {async first(){return existing;},async all(){return {results:[]};},async run(){return {meta:{changes:1}};}};}};}};
  const env={MEDIDOCS_STORAGE_DB:db,MEDIDOCS_STORAGE_SECRET:"test-secret",B2_KEY_ID:"key",B2_APPLICATION_KEY:"secret"};
  const response=await worker.fetch(new Request("https://gateway.test/v2/object?key=documents%2Fprivate%2Fexisting.pdf",{method:"PUT",headers:{authorization:"Bearer test-secret","content-type":"application/pdf","content-length":"3"},body:"new"}),env);
  const data=await response.json();
  assert.equal(response.status,409);
  assert.match(data.error,/versioned/i);
  assert.equal(providerCalls,0);
});

test("Backblaze exact noncurrent version deletion decrements only confirmed version bytes", async () => {
  const logical={id:"b2-object",object_key:"documents/private/history.pdf",provider:"backblaze-b2",account_id:"account-b2",bucket_id:"b2-primary-bucket",size_bytes:7,state:"ready",updated_at:"2026-12-28T12:00:00.000Z",account_status:"active",inventory_scan_id:null};
  const version={id:"version-row-1",provider:"backblaze-b2",bucket_id:"b2-primary-bucket",object_id:"b2-object",object_key:logical.object_key,provider_version_id:"old-version-123",size_bytes:7,is_latest:0,state:"ready",account_status:"active",inventory_scan_id:null,bucket_name:"medidocs-archive",endpoint:"https://s3.us-east-005.backblazeb2.com",region:"us-east-005"};
  let batches=[],lockSql="",providerUrl="";
  const db={
    prepare(sql){return {sql,bind(...args){return {sql,args,async first(){if(sql.includes("FROM medidocs_storage_objects o"))return logical;if(sql.includes("FROM medidocs_storage_object_versions v"))return version;return null;},async run(){lockSql=sql;return {meta:{changes:1}};}};}};},
    async batch(items){batches.push(items);return items.map(()=>({meta:{changes:1}}));}
  };
  const env={MEDIDOCS_STORAGE_DB:db,MEDIDOCS_STORAGE_SECRET:"test-secret",B2_KEY_ID:"test-key-id",B2_APPLICATION_KEY:"test-application-key"};
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async target=>{providerUrl=String(target);return new Response(null,{status:204});};
  try {
    const response=await worker.fetch(new Request("https://gateway.test/v2/object?key="+encodeURIComponent(logical.object_key)+"&versionId=old-version-123",{method:"DELETE",headers:{authorization:"Bearer test-secret"}}),env);
    const data=await response.json();
    assert.equal(response.status,200);
    assert.equal(data.deleted,true);
    assert.equal(data.providerVersionId,"old-version-123");
    assert.match(providerUrl,/versionId=old-version-123/);
    assert.match(lockSql,/state='pending_delete'/);
    assert.match(batches[0][0].sql,/state='deleted'/);
    assert.match(batches[0][1].sql,/used_bytes=MAX\(0,used_bytes-\?\)/);
    assert.equal(batches[0][1].args[0],7);
  } finally { globalThis.fetch=originalFetch; }
});


test("Backblaze latest version deletion remains blocked", async () => {
  const logical={id:"b2-object",object_key:"documents/private/current.pdf",provider:"backblaze-b2",account_id:"account-b2",bucket_id:"b2-primary-bucket",size_bytes:7,state:"ready",updated_at:"2026-12-28T12:00:00.000Z",account_status:"active",inventory_scan_id:null};
  const version={id:"version-current",bucket_id:"b2-primary-bucket",object_id:"b2-object",object_key:logical.object_key,provider_version_id:"latest-version",size_bytes:7,is_latest:1,state:"ready",account_status:"active",inventory_scan_id:null,bucket_name:"medidocs-archive",endpoint:"https://s3.us-east-005.backblazeb2.com",region:"us-east-005"};
  const db={prepare(sql){return {bind(){return {async first(){return sql.includes("FROM medidocs_storage_objects o")?logical:version;},async run(){return {meta:{changes:1}};}};}};}};
  const env={MEDIDOCS_STORAGE_DB:db,MEDIDOCS_STORAGE_SECRET:"test-secret",B2_KEY_ID:"test-key-id",B2_APPLICATION_KEY:"test-application-key"};
  const response=await worker.fetch(new Request("https://gateway.test/v2/object?key="+encodeURIComponent(logical.object_key)+"&versionId=latest-version",{method:"DELETE",headers:{authorization:"Bearer test-secret"}}),env);
  assert.equal(response.status,409);
  assert.match((await response.json()).error,/latest B2 version cannot be deleted/);
});


test("Backblaze deletion is blocked because name-only DELETE retains old versions", async () => {
  const row={id:"b2-object",object_key:"documents/private/existing.pdf",provider:"backblaze-b2",account_id:"account-b2",bucket_id:"b2-primary-bucket",size_bytes:7,state:"ready",updated_at:"2026-12-28T12:00:00.000Z",account_status:"active"};
  let updates=0;
  const db={prepare(sql){return {bind(){return {async first(){return row;},async run(){updates++;return {meta:{changes:1}};}};}};}};
  const env={MEDIDOCS_STORAGE_DB:db,MEDIDOCS_STORAGE_SECRET:"test-secret"};
  const response=await worker.fetch(new Request("https://gateway.test/v2/object?key=documents%2Fprivate%2Fexisting.pdf",{method:"DELETE",headers:{authorization:"Bearer test-secret"}}),env);
  const data=await response.json();
  assert.equal(response.status,409);
  assert.match(data.error,/versioned/i);
  assert.equal(updates,0);
});


test("R2 deletion is blocked while a provider inventory scan is active", async () => {
  const row={id:"object-delete-scan",object_key:"documents/private/scan.pdf",provider:"cloudflare-r2",account_id:"account-1",bucket_id:"r2-main",size_bytes:7,state:"ready",updated_at:"2026-12-28T12:00:00.000Z",account_status:"active",inventory_scan_id:"scan-in-progress"};
  let providerDeletes=0,updates=0;
  const db={prepare(sql){return {bind(){return {async first(){return row;},async run(){updates++;return {meta:{changes:1}};}};}};}};
  const env={MEDIDOCS_STORAGE_DB:db,MEDIDOCS_STORAGE_SECRET:"test-secret",MEDIDOCS_R2:{async delete(){providerDeletes++;}}};
  const response=await worker.fetch(new Request("https://gateway.test/v2/object?key=documents%2Fprivate%2Fscan.pdf",{method:"DELETE",headers:{authorization:"Bearer test-secret"}}),env);
  const data=await response.json();
  assert.equal(response.status,409);
  assert.match(data.error,/inventory is in progress/);
  assert.equal(providerDeletes,0);
  assert.equal(updates,0);
});


function versionReconciliationFixture(headStatus) {
  const row={id:"version-pending-1",provider:"backblaze-b2",bucket_id:"b2-primary-bucket",object_id:"b2-object",object_key:"documents/private/history.pdf",provider_version_id:"old-version-123",size_bytes:7,is_latest:0,state:"pending_delete",bucket_name:"medidocs-archive",endpoint:"https://s3.us-east-005.backblazeb2.com",region:"us-east-005",account_status:"active"};
  const batches=[];
  const db={
    prepare(sql){return {sql,bind(...args){return {sql,args,async first(){return sql.includes("FROM medidocs_storage_object_versions v")?row:null;}};}};},
    async batch(items){batches.push(items);return items.map(()=>({meta:{changes:1}}));}
  };
  return {row,batches,env:{MEDIDOCS_STORAGE_DB:db,MEDIDOCS_STORAGE_SECRET:"test-secret",B2_KEY_ID:"test-key-id",B2_APPLICATION_KEY:"test-application-key"},headStatus};
}

test("B2 version reconciliation finalizes and releases bytes only when exact-version HEAD returns 404", async () => {
  const f=versionReconciliationFixture(404), originalFetch=globalThis.fetch;
  globalThis.fetch=async (_target,init)=>{assert.equal(init.method,"HEAD");return new Response(null,{status:f.headStatus});};
  try {
    const response=await worker.fetch(new Request("https://gateway.test/v1/admin/version-deletion",{method:"POST",headers:{authorization:"Bearer test-secret","content-type":"application/json"},body:JSON.stringify({versionRecordId:f.row.id})}),f.env);
    const data=await response.json();
    assert.equal(response.status,200);
    assert.equal(data.action,"delete_finalized");
    assert.match(f.batches[0][0].sql,/state='deleted'/);
    assert.match(f.batches[0][1].sql,/used_bytes=MAX\(0,used_bytes-\?\)/);
    assert.equal(f.batches[0][1].args[0],7);
  } finally { globalThis.fetch=originalFetch; }
});

test("B2 version reconciliation restores ready state and retains bytes when exact-version HEAD returns 200", async () => {
  const f=versionReconciliationFixture(200), originalFetch=globalThis.fetch;
  globalThis.fetch=async (_target,init)=>{assert.equal(init.method,"HEAD");return new Response(null,{status:f.headStatus});};
  try {
    const response=await worker.fetch(new Request("https://gateway.test/v1/admin/version-deletion",{method:"POST",headers:{authorization:"Bearer test-secret","content-type":"application/json"},body:JSON.stringify({versionRecordId:f.row.id})}),f.env);
    const data=await response.json();
    assert.equal(response.status,200);
    assert.equal(data.action,"delete_rolled_back");
    assert.match(f.batches[0][0].sql,/state='ready'/);
    assert.equal(f.batches[0].length,2);
    assert.doesNotMatch(f.batches[0][1].sql,/used_bytes/);
  } finally { globalThis.fetch=originalFetch; }
});

test("B2 version reconciliation preserves pending state and charged bytes when HEAD is inconclusive", async () => {
  const f=versionReconciliationFixture(503), originalFetch=globalThis.fetch;
  globalThis.fetch=async (_target,init)=>{assert.equal(init.method,"HEAD");return new Response(null,{status:f.headStatus});};
  try {
    const response=await worker.fetch(new Request("https://gateway.test/v1/admin/version-deletion",{method:"POST",headers:{authorization:"Bearer test-secret","content-type":"application/json"},body:JSON.stringify({versionRecordId:f.row.id})}),f.env);
    const data=await response.json();
    assert.equal(response.status,503);
    assert.match(data.error,/ambiguous|did not establish/);
    assert.equal(f.batches.length,0);
  } finally { globalThis.fetch=originalFetch; }
});

test("B2 version deletion does not enter pending state when stored credentials cannot be decrypted", async () => {
  const logical={id:"b2-object",object_key:"documents/private/history.pdf",provider:"backblaze-b2",account_id:"account-b2",bucket_id:"b2-primary-bucket",size_bytes:7,state:"ready",updated_at:"2026-12-28T12:00:00.000Z",account_status:"active",inventory_scan_id:null};
  const version={id:"version-row-1",bucket_id:"b2-primary-bucket",object_id:"b2-object",object_key:logical.object_key,provider_version_id:"old-version-123",size_bytes:7,is_latest:0,state:"ready",account_status:"active",inventory_scan_id:null,bucket_name:"medidocs-archive",endpoint:"https://s3.us-east-005.backblazeb2.com",region:"us-east-005",credential_ciphertext:"invalid",credential_iv:"invalid"};
  let lockCalls=0,providerCalls=0;
  const db={prepare(sql){return {bind(){return {async first(){return sql.includes("FROM medidocs_storage_objects o")?logical:version;},async run(){lockCalls++;return {meta:{changes:1}};}};}};}};
  const env={MEDIDOCS_STORAGE_DB:db,MEDIDOCS_STORAGE_SECRET:"test-secret",MEDIDOCS_STORAGE_VAULT_KEY:"invalid-base64"};
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async()=>{providerCalls++;return new Response(null,{status:204});};
  try {
    const response=await worker.fetch(new Request("https://gateway.test/v2/object?key="+encodeURIComponent(logical.object_key)+"&versionId=old-version-123",{method:"DELETE",headers:{authorization:"Bearer test-secret"}}),env);
    assert.equal(response.status,503);
    assert.equal(lockCalls,0);
    assert.equal(providerCalls,0);
  } finally { globalThis.fetch=originalFetch; }
});


test("document access is authenticated and atomically records one free view", async () => {
  const batches = [];
  const db = {
    prepare(sql) {
      return { bind(...args) { return { sql, args, async first() {
        if (sql.includes("SELECT data_json FROM firestore_documents")) {
          return args[0] === "users/student-1"
            ? { data_json: JSON.stringify({ banned:false, freeDocumentViewCount:0, subscriptionApproved:false, subscriptionStatus:"inactive" }) }
            : { data_json: JSON.stringify({ status:"free", title:"Test document" }) };
        }
        return null;
      } }; } };
    },
    async batch(statements) { batches.push(statements); return [{ meta:{changes:1} }, { meta:{changes:1} }]; }
  };
  const env = { MEDIDOCS_STORAGE_SECRET:"test-secret", MEDIDOCS_STORAGE_DB:db };
  const response = await worker.fetch(new Request("https://gateway.invalid/v2/document-access", {
    method:"POST",
    headers:{ authorization:"Bearer test-secret", "content-type":"application/json" },
    body:JSON.stringify({ uid:"student-1", documentPath:"RESOURCES_STUDYPEDIA/course-1/semesters/sem-1/courseunits/unit-1/documents/doc-1" })
  }), env);
  assert.equal(response.status,200);
  assert.equal((await response.json()).allowed,true);
  assert.equal(batches.length,1);
  assert.match(batches[0][0].sql,/INSERT OR IGNORE INTO medidocs_document_access/);
  assert.match(batches[0][1].sql,/changes\(\)=1/);
});

test("document access endpoint rejects missing service authentication", async () => {
  const response = await worker.fetch(new Request("https://gateway.invalid/v2/document-access", {
    method:"POST",
    headers:{ "content-type":"application/json" },
    body:JSON.stringify({ uid:"student-1", documentPath:"RESOURCES_STUDYPEDIA/course-1/semesters/sem-1/courseunits/unit-1/documents/doc-1" })
  }), { MEDIDOCS_STORAGE_SECRET:"test-secret", MEDIDOCS_STORAGE_DB:{} });
  assert.equal(response.status,401);
});


test("IDrive e2 account registration encrypts its S3 credentials and leaves the account paused", async () => {
  let batchStatements = [];
  const db = {
    prepare(sql) { return { bind(...args) { return { sql, args }; } }; },
    async batch(statements) { batchStatements = statements; return statements.map(() => ({ success: true })); }
  };
  const env = {
    MEDIDOCS_STORAGE_SECRET: "test-secret",
    MEDIDOCS_STORAGE_VAULT_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    MEDIDOCS_STORAGE_DB: db
  };
  const response = await worker.fetch(new Request("https://gateway.invalid/v1/admin/accounts", {
    method: "POST",
    headers: { authorization: "Bearer test-secret", "content-type": "application/json" },
    body: JSON.stringify({
      provider: "idrive-e2",
      label: "MediDocs IDrive e2",
      bucketName: "medidocs-e2-test",
      endpoint: "https://s3.us-west-4.idrivee2.com",
      region: "us-west-4",
      keyId: "idrive-access-key",
      applicationKey: "idrive-secret-access-key",
      capacityBytes: 10000000000
    })
  }), env);
  assert.equal(response.status, 201);
  const payload = await response.json();
  assert.equal(payload.account.provider, "idrive-e2");
  assert.equal(payload.account.status, "paused");
  assert.equal(batchStatements.length, 3);
  assert.notEqual(batchStatements[0].args[4], "idrive-secret-access-key");
  assert.notEqual(batchStatements[0].args[5], "idrive-secret-access-key");
  assert.equal(batchStatements[1].args[3], "https://s3.us-west-4.idrivee2.com");
  assert.equal(batchStatements[1].args[4], "us-west-4");
});

test("IDrive e2 registration rejects a mismatched endpoint region before writing credentials", async () => {
  let writes = 0;
  const db = {
    prepare(sql) { return { bind(...args) { return { sql, args }; } }; },
    async batch() { writes++; return []; }
  };
  const env = {
    MEDIDOCS_STORAGE_SECRET: "test-secret",
    MEDIDOCS_STORAGE_VAULT_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    MEDIDOCS_STORAGE_DB: db
  };
  const response = await worker.fetch(new Request("https://gateway.invalid/v1/admin/accounts", {
    method: "POST",
    headers: { authorization: "Bearer test-secret", "content-type": "application/json" },
    body: JSON.stringify({
      provider: "idrive-e2", label: "Invalid IDrive", bucketName: "bucket",
      endpoint: "https://s3.us-east-1.idrivee2.com", region: "us-west-4",
      keyId: "id", applicationKey: "secret", capacityBytes: 1000000000
    })
  }), env);
  assert.equal(response.status, 400);
  assert.equal(writes, 0);
});


test("provider-neutral S3 adapter accepts only matching regional Backblaze and IDrive endpoints", () => {
  assert.equal(validS3Endpoint({provider:"backblaze-b2",endpoint:"https://s3.us-west-004.backblazeb2.com",region:"us-west-004"}).hostname,"s3.us-west-004.backblazeb2.com");
  assert.equal(validS3Endpoint({provider:"idrive-e2",endpoint:"https://s3.us-west-4.idrivee2.com",region:"us-west-4"}).hostname,"s3.us-west-4.idrivee2.com");
  assert.throws(() => validS3Endpoint({provider:"idrive-e2",endpoint:"https://s3.us-west-4.backblazeb2.com",region:"us-west-4"}),/do not match/);
  assert.throws(() => validS3Endpoint({provider:"idrive-e2",endpoint:"http://s3.us-west-4.idrivee2.com",region:"us-west-4"}),/HTTPS/);
  assert.throws(() => validS3Endpoint({provider:"idrive-e2",endpoint:"https://s3.us-west-4.idrivee2.com.attacker.invalid",region:"us-west-4"}),/do not match/);
  assert.throws(() => validS3Endpoint({provider:"idrive-e2",endpoint:"https://user:pass@s3.us-west-4.idrivee2.com",region:"us-west-4"}),/HTTPS/);
});

test("Backblaze and IDrive share the versioned S3 lifecycle contract", () => {
  assert.equal(isVersionedS3Provider("backblaze-b2"),true);
  assert.equal(isVersionedS3Provider("idrive-e2"),true);
  assert.equal(isVersionedS3Provider("cloudflare-r2"),false);
});


test("IDrive versioned objects are protected from overwrite before provider access", async () => {
  const existing={id:"idrive-object",provider:"idrive-e2",account_id:"idrive-account",bucket_id:"idrive-bucket",size_bytes:9,state:"ready",updated_at:"2026-12-29T08:00:00.000Z"};
  const db={prepare(sql){return {bind(){return {async first(){return existing;},async all(){return {results:[]};}};}};}};
  const env={MEDIDOCS_STORAGE_DB:db,MEDIDOCS_STORAGE_SECRET:"test-secret"};
  const response=await worker.fetch(new Request("https://gateway.test/v2/object?key=documents%2Fprivate%2Fexisting.pdf",{method:"PUT",headers:{authorization:"Bearer test-secret","content-type":"application/pdf","content-length":"3"},body:"new"}),env);
  assert.equal(response.status,409);
  assert.match((await response.json()).error,/Versioned S3 objects/);
});


test("IDrive e2 requests use the regional S3 host, SigV4 credentials and byte-range header", async () => {
  const originalFetch=globalThis.fetch;
  let capturedUrl="",capturedInit=null;
  globalThis.fetch=async (url,init)=>{capturedUrl=String(url);capturedInit=init;return new Response("ok",{status:206,headers:{"content-range":"bytes 0-1/4"}});};
  try {
    const response=await s3CompatibleFetch("GET",{provider:"idrive-e2",bucket_name:"medidocs-archive",endpoint:"https://s3.us-west-4.idrivee2.com",region:"us-west-4"},"documents/private/file.pdf",{keyId:"test-access-key",applicationKey:"test-secret-key"},null,"bytes=0-1");
    assert.equal(response.status,206);
    assert.match(capturedUrl,/^https:\/\/s3\.us-west-4\.idrivee2\.com\/medidocs-archive\/documents\/private\/file\.pdf$/);
    assert.equal(capturedInit.headers.get("range"),"bytes=0-1");
    assert.match(capturedInit.headers.get("authorization"),/Credential=test-access-key\/\d{8}\/us-west-4\/s3\/aws4_request/);
    assert.match(capturedInit.headers.get("authorization"),/Signature=[a-f0-9]{64}$/);
  } finally { globalThis.fetch=originalFetch; }
});

test("IDrive S3 adapter rejects endpoint spoofing before making a provider request", async () => {
  const originalFetch=globalThis.fetch;
  let calls=0;
  globalThis.fetch=async()=>{calls++;return new Response(null,{status:200});};
  try {
    await assert.rejects(
      s3CompatibleFetch("GET",{provider:"idrive-e2",bucket_name:"medidocs-archive",endpoint:"https://s3.us-west-4.idrivee2.com.attacker.invalid",region:"us-west-4"},"documents/private/file.pdf",{keyId:"test-access-key",applicationKey:"test-secret-key"},null),
      /do not match/
    );
    assert.equal(calls,0);
  } finally { globalThis.fetch=originalFetch; }
});


test("IDrive account verification reuses decrypted credentials for bucket versioning check", async () => {
  const vaultBytes=crypto.getRandomValues(new Uint8Array(32));
  const vaultKey=await crypto.subtle.importKey("raw",vaultBytes,"AES-GCM",false,["encrypt"]);
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const credentialBytes=new TextEncoder().encode(JSON.stringify({keyId:"idrive-access-key",applicationKey:"idrive-secret-key"}));
  const ciphertext=await crypto.subtle.encrypt({name:"AES-GCM",iv},vaultKey,credentialBytes);
  const encode=value=>Buffer.from(value).toString("base64");
  const row={id:"idrive-account",provider:"idrive-e2",credential_ciphertext:encode(ciphertext),credential_iv:encode(iv),bucket_id:"idrive-bucket",bucket_name:"medidocs-archive",endpoint:"https://s3.us-west-4.idrivee2.com",region:"us-west-4"};
  const updates=[];
  const db={prepare(sql){return {bind(...args){return {
    async first(){return row;},
    async run(){updates.push({sql,args});return {meta:{changes:1}};}
  };}};}};
  const originalFetch=globalThis.fetch;
  const calls=[];
  globalThis.fetch=async(url,init)=>{
    calls.push({url:String(url),authorization:init.headers.get("authorization")});
    return calls.length===1
      ? new Response("<ListBucketResult/>",{status:200})
      : new Response("<VersioningConfiguration><Status>Enabled</Status></VersioningConfiguration>",{status:200});
  };
  try {
    const response=await verifyAccount({MEDIDOCS_STORAGE_DB:db,MEDIDOCS_STORAGE_VAULT_KEY:encode(vaultBytes)},"idrive-account");
    const result=await response.json();
    assert.equal(response.status,200);
    assert.equal(result.verified,true);
    assert.equal(result.status,undefined);
    assert.equal(calls.length,2);
    assert.ok(calls.every(call=>call.url.startsWith("https://s3.us-west-4.idrivee2.com/medidocs-archive")));
    assert.ok(calls.every(call=>call.authorization.includes("Credential=idrive-access-key/")));
    assert.equal(updates.length,1);
    assert.match(updates[0].sql,/status='active'/);
  } finally { globalThis.fetch=originalFetch; }
});


test("IDrive version inventory parses provider versions and pagination totals", async () => {
  const originalFetch=globalThis.fetch;
  let requestUrl="",requestAuth="";
  globalThis.fetch=async(url,init)=>{
    requestUrl=String(url);
    requestAuth=init.headers.get("authorization");
    return new Response(`<?xml version="1.0"?>
<ListVersionsResult>
  <IsTruncated>false</IsTruncated>
  <Version><Key>documents/biology/notes.pdf</Key><VersionId>idrive-version-001</VersionId><IsLatest>true</IsLatest><LastModified>2026-12-29T07:00:00.000Z</LastModified><ETag>"abc123"</ETag><Size>4096</Size></Version>
  <DeleteMarker><Key>documents/biology/old.pdf</Key><VersionId>idrive-marker-001</VersionId><IsLatest>false</IsLatest><LastModified>2026-12-28T07:00:00.000Z</LastModified></DeleteMarker>
</ListVersionsResult>`,{status:200});
  };
  try {
    const page=await providerInventoryPage({},{
      provider:"idrive-e2",bucket_name:"medidocs-archive",
      endpoint:"https://s3.us-west-4.idrivee2.com",region:"us-west-4"
    },{keyId:"idrive-access-key",applicationKey:"idrive-secret-key"},null);
    assert.equal(page.count,2);
    assert.equal(page.bytes,4096);
    assert.equal(page.truncated,false);
    assert.equal(page.entries[0].versionId,"idrive-version-001");
    assert.equal(page.entries[0].isLatest,true);
    assert.equal(page.entries[1].isDeleteMarker,true);
    assert.equal(page.entries[1].size,0);
    assert.match(requestUrl,/\?max-keys=1000&versions=$/);
    assert.match(requestAuth,/Credential=idrive-access-key\/\d{8}\/us-west-4\/s3\/aws4_request/);
  } finally { globalThis.fetch=originalFetch; }
});


test("credential rotation encrypts new credentials, pauses the account and preserves its bucket", async () => {
  const vaultBytes=crypto.getRandomValues(new Uint8Array(32));
  const encode=value=>Buffer.from(value).toString("base64");
  const account={id:"idrive-account",provider:"idrive-e2",bucket_id:"idrive-bucket"};
  const statements=[];
  const db={prepare(sql){return {bind(...args){return {sql,args,async first(){if(sql.includes("SELECT a.id,a.provider,b.id"))return account;return null;}};}};},async batch(items){statements.push(...items);return [{meta:{changes:1}},{meta:{changes:1}}];}};
  const response=await rotateAccountCredentials(new Request("https://gateway.test",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({keyId:"new-idrive-key",applicationKey:"new-idrive-secret"})}),{MEDIDOCS_STORAGE_DB:db,MEDIDOCS_STORAGE_VAULT_KEY:encode(vaultBytes)},"idrive-account");
  const result=await response.json();
  assert.equal(response.status,200);
  assert.equal(result.status,"paused");
  assert.equal(result.requiresVerification,true);
  assert.equal(statements.length,2);
  assert.match(statements[0].sql,/status='paused'/);
  assert.match(statements[0].sql,/last_verified_at=NULL/);
  assert.equal(statements[0].args[4],"idrive-account");
  assert.equal(statements[1].args[1],"account.credentials.rotated");
  assert.equal(statements[1].args[3],"idrive-bucket");
  assert.equal(statements[1].args[4],JSON.stringify({provider:"idrive-e2"}));
  assert.ok(!JSON.stringify(result).includes("new-idrive-secret"));
  const key=await crypto.subtle.importKey("raw",vaultBytes,"AES-GCM",false,["decrypt"]);
  const clear=await crypto.subtle.decrypt({name:"AES-GCM",iv:Buffer.from(statements[0].args[1],"base64")},key,Buffer.from(statements[0].args[0],"base64"));
  assert.deepEqual(JSON.parse(new TextDecoder().decode(clear)),{keyId:"new-idrive-key",applicationKey:"new-idrive-secret"});
});

test("credential rotation rejects missing accounts and duplicate fingerprints", async () => {
  const vault=Buffer.alloc(32,7).toString("base64");
  for(const [account,expected] of [[null,404],[{id:"idrive-account",provider:"idrive-e2",bucket_id:"b",duplicate:true},409]]) {
    const db={prepare(sql){return {bind(){return {async first(){if(sql.includes("SELECT a.id,a.provider,b.id"))return account;if(sql.includes("SELECT id FROM medidocs_storage_accounts"))return account?.duplicate?{id:"other-account"}:null;return null;}};}};},async batch(){throw Error("must not write");}};
    const response=await rotateAccountCredentials(new Request("https://gateway.test",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({keyId:"key",applicationKey:"secret"})}),{MEDIDOCS_STORAGE_DB:db,MEDIDOCS_STORAGE_VAULT_KEY:vault},"idrive-account");
    assert.equal(response.status,expected);
  }
});

test("credential rotation rejects malformed payloads without writing", async () => {
  let writes=0;
  const db={prepare(sql){return {bind(){return {async first(){return sql.includes("SELECT a.id,a.provider,b.id")?{id:"a",provider:"idrive-e2",bucket_id:"b"}:null;}};}};},async batch(){writes++;}};
  const response=await rotateAccountCredentials(new Request("https://gateway.test",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({keyId:"bad key",applicationKey:"secret"})}),{MEDIDOCS_STORAGE_DB:db,MEDIDOCS_STORAGE_VAULT_KEY:Buffer.alloc(32,1).toString("base64")},"a");
  assert.equal(response.status,400);
  assert.equal(writes,0);
});


test("credential rotation route rejects unauthenticated requests before database access", async () => {
  let reads=0;
  const response=await worker.fetch(new Request("https://gateway.test/v1/admin/accounts/idrive-account/credentials",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({keyId:"key",applicationKey:"secret"})}),{
    MEDIDOCS_STORAGE_SECRET:"expected-secret",
    MEDIDOCS_STORAGE_DB:{prepare(){reads++;throw Error("database must not be accessed");}}
  });
  assert.equal(response.status,401);
  assert.equal(reads,0);
});


function signedDocumentToken(secret,claims) {
  const payload=Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature=createHmac("sha256",secret).update(payload).digest("base64url");
  return payload+"."+signature;
}

function privateDocumentSetup(overrides={}) {
  const uid="student-private-1";
  const documentPath="RESOURCES_STUDYPEDIA/course/semesters/sem/courseunits/unit/documents/lecture";
  const storageKey="documents/private/lecture.pdf";
  const document={status:"free",storageKey,storageProvider:"cloudflare-r2",storageR2Verified:true,fileName:"lecture.pdf",...(overrides.document||{})};
  const profile={banned:false,subscriptionApproved:false,subscriptionStatus:"inactive",...(overrides.profile||{})};
  let hasAccess=overrides.hasAccess!==false;
  let reads=0, cacheMatches=0;
  const objectRow={object_key:storageKey,provider:"cloudflare-r2",updated_at:"2026-12-29T10:00:00.000Z",content_type:"application/pdf",etag:'"private-etag"',size_bytes:11};
  const db={
    prepare(sql) {
      return {bind(...args) {return {sql,args,async first() {
        if(sql.includes("SELECT data_json FROM firestore_documents WHERE path=?")) {
          if(args[0]===documentPath) return {data_json:JSON.stringify(document)};
          if(args[0]==="users/"+uid) return {data_json:JSON.stringify(profile)};
        }
        if(sql.includes("FROM medidocs_document_access")) return hasAccess?{found:1}:null;
        if(sql.includes("FROM medidocs_storage_objects o JOIN")) return overrides.objectMissing?null:objectRow;
        return null;
      }};}};
    }
  };
  const r2={
    async get(key) {
      reads++;
      assert.equal(key,storageKey);
      const response=new Response("private-pdf",{headers:{"content-type":"application/pdf"}});
      return {body:response.body,size:11,httpEtag:'"private-etag"',range:null,writeHttpMetadata(headers){headers.set("content-type","application/pdf");}};
    }
  };
  const entries=new Map();
  const previousCaches=globalThis.caches;
  globalThis.caches={default:{
    async match(request){cacheMatches++;return entries.get(request.url)?.clone()||undefined;},
    async put(request,response){entries.set(request.url,response.clone());}
  }};
  const env={MEDIDOCS_STORAGE_SECRET:"private-test-secret",MEDIDOCS_STORAGE_DB:db,MEDIDOCS_R2:r2};
  const claims={v:1,uid,documentPath,storageKey,expiresAt:Date.now()+10*60*1000,download:false,filename:"lecture.pdf",...(overrides.claims||{})};
  const request=token=>new Request("https://medidocs-storage-gateway.example.test/v2/document-content?token="+encodeURIComponent(token));
  return {env,uid,documentPath,storageKey,document,profile,claims,token:signedDocumentToken(env.MEDIDOCS_STORAGE_SECRET,claims),request,stats:()=>({reads,cacheMatches,cacheEntries:entries.size}),setAccess(value){hasAccess=value;},restore(){if(previousCaches===undefined)delete globalThis.caches;else globalThis.caches=previousCaches;}};
}

test("private document content is authorized before cache lookup and cached at the edge", async () => {
  const h=privateDocumentSetup();
  try {
    const first=await worker.fetch(h.request(h.token),h.env);
    assert.equal(first.status,200);
    assert.equal(first.headers.get("cache-control"),"private, no-store");
    assert.equal(first.headers.get("content-disposition"),'inline; filename="lecture.pdf"; filename*=UTF-8\'\'lecture.pdf');
    assert.equal(first.headers.get("x-medidocs-cache"),"MISS");
    assert.equal(await first.text(),"private-pdf");

    const second=await worker.fetch(h.request(h.token),h.env);
    assert.equal(second.status,200);
    assert.equal(second.headers.get("x-medidocs-cache"),"HIT");
    assert.equal(await second.text(),"private-pdf");
    assert.deepEqual(h.stats(),{reads:1,cacheMatches:2,cacheEntries:1});

    h.profile.banned=true;
    const denied=await worker.fetch(h.request(h.token),h.env);
    assert.equal(denied.status,403);
    assert.equal((await denied.json()).error,"This account is not permitted to access documents.");
    assert.equal(h.stats().cacheMatches,2);
  } finally { h.restore(); }
});

test("private document links reject invalid signatures and expired claims before D1 access", async () => {
  const h=privateDocumentSetup();
  try {
    const invalid=await worker.fetch(h.request(h.token+"x"),h.env);
    assert.equal(invalid.status,401);
    const expiredClaims={...h.claims,expiresAt:Date.now()-1000};
    const expired=await worker.fetch(h.request(signedDocumentToken(h.env.MEDIDOCS_STORAGE_SECRET,expiredClaims)),h.env);
    assert.equal(expired.status,401);
    assert.deepEqual(h.stats(),{reads:0,cacheMatches:0,cacheEntries:0});
  } finally { h.restore(); }
});

test("premium documents require an active subscription even when a free-view row exists", async () => {
  const h=privateDocumentSetup({document:{status:"premium"},profile:{subscriptionApproved:true,subscriptionStatus:"expired",subscriptionExpiry:"2026-12-01T00:00:00.000Z"}});
  try {
    const response=await worker.fetch(h.request(h.token),h.env);
    assert.equal(response.status,403);
    assert.match((await response.json()).error,/active subscription/);
    assert.equal(h.stats().reads,0);
  } finally { h.restore(); }
});

test("free documents require a recorded D1 access grant and a ready R2 object", async () => {
  const noGrant=privateDocumentSetup({hasAccess:false});
  try {
    const denied=await worker.fetch(noGrant.request(noGrant.token),noGrant.env);
    assert.equal(denied.status,403);
    assert.equal(noGrant.stats().reads,0);
  } finally { noGrant.restore(); }

  const missingObject=privateDocumentSetup({objectMissing:true});
  try {
    const missing=await worker.fetch(missingObject.request(missingObject.token),missingObject.env);
    assert.equal(missing.status,404);
    assert.equal(missingObject.stats().reads,0);
  } finally { missingObject.restore(); }
});

test("range requests bypass the shared private edge cache", async () => {
  const h=privateDocumentSetup();
  try {
    const request=new Request(h.request(h.token),{headers:{range:"bytes=0-2"}});
    const response=await worker.fetch(request,h.env);
    assert.equal(response.status,200);
    assert.equal(response.headers.get("x-medidocs-cache"),"BYPASS");
    assert.equal(h.stats().cacheEntries,0);
    assert.equal(h.stats().reads,1);
  } finally { h.restore(); }
});


test("Firestore Timestamp subscription expiries are recognized by D1 entitlement checks", async () => {
  const h=privateDocumentSetup({
    document:{status:"premium"},
    profile:{subscriptionApproved:true,subscriptionStatus:"active",subscriptionExpiry:{seconds:Math.floor(Date.now()/1000)+3600}},
    hasAccess:false
  });
  try {
    const response=await worker.fetch(new Request("https://gateway.example.test/v2/document-access",{
      method:"POST",
      headers:{authorization:"Bearer private-test-secret","content-type":"application/json"},
      body:JSON.stringify({uid:h.uid,documentPath:h.documentPath})
    }),h.env);
    assert.equal(response.status,200);
    const result=await response.json();
    assert.equal(result.allowed,true);
    assert.equal(result.subscription,true);
  } finally { h.restore(); }
});
