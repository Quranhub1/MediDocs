import { createClient } from "@libsql/client/web";
import { createD1Adapter } from "./libsql-d1-adapter.mjs";
const enc = new TextEncoder();
const MAX_BYTES = 50000000;
const MAX_FREE_BUCKET_CAPACITY_BYTES = 10000000000;
const R2_CAPACITY_BYTES = 9500000000;
const B2_CAPACITY_BYTES = 9500000000;
const json = (data, status=200) => new Response(JSON.stringify(data), {status, headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","access-control-allow-origin":"*","access-control-expose-headers":"content-disposition,content-length,content-range,accept-ranges,etag,x-medidocs-cache"}});
const hex = b => [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("");
const hash = async v => hex(await crypto.subtle.digest("SHA-256", v));
const hmac = (k,v) => crypto.subtle.sign("HMAC", k, enc.encode(v));
const importHmac = raw => crypto.subtle.importKey("raw", raw, {name:"HMAC",hash:"SHA-256"}, false, ["sign"]);
const awsEncode = s => encodeURIComponent(s).replace(/[!'()*]/g,c=>"%"+c.charCodeAt(0).toString(16).toUpperCase());
const canonicalQueryString = url => [...url.searchParams.entries()].map(([name,value])=>[awsEncode(name),awsEncode(value)]).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:a[1]<b[1]?-1:a[1]>b[1]?1:0).map(([name,value])=>name+"="+value).join("&");
const equal = (a,b) => { a=enc.encode(String(a||"").trim()); b=enc.encode(String(b||"").trim()); let d=a.length^b.length; for(let i=0;i<Math.max(a.length,b.length);i++) d|=(a[i]||0)^(b[i]||0); return d===0; };
const isVersionedS3Provider = provider => provider==="backblaze-b2";
const validS3Endpoint = bucket => {
  let endpoint;
  try { endpoint=new URL(bucket.endpoint); } catch { throw new Error("Storage provider endpoint is invalid."); }
  if(endpoint.protocol!=="https:" || endpoint.username || endpoint.password || endpoint.port || endpoint.pathname!=="/" || endpoint.search || endpoint.hash) throw new Error("Storage provider endpoint must be a clean HTTPS regional S3 origin.");
  const host=endpoint.hostname.toLowerCase(), region=String(bucket.region||"").toLowerCase();
  const expected=bucket.provider==="backblaze-b2" ? /^s3\.([a-z0-9-]+)\.backblazeb2\.com$/ : bucket.provider==="idrive-e2" ? /^s3\.([a-z0-9-]+)\.idrivee2\.com$/ : null;
  const match=expected && expected.exec(host);
  if(!match || !region || match[1]!==region) throw new Error("Storage provider endpoint host and configured region do not match the registered provider.");
  return endpoint;
};
const validKey = s => { const k=String(s||""); return k.length>0 && k.length<=1024 && !k.startsWith("/") && !k.endsWith("/") && !k.includes("\\") && !/[\u0000-\u001f\u007f]/.test(k) && k.split("/").every(p=>p && p!=="." && p!=="..") ? k : ""; };

const base64UrlToBytes = value => {
  const normalized=String(value||"").replace(/-/g,"+").replace(/_/g,"/");
  const padded=normalized+"=".repeat((4-normalized.length%4)%4);
  return Uint8Array.from(atob(padded),c=>c.charCodeAt(0));
};
async function verifyDocumentDeliveryToken(env, token) {
  try {
    const [encoded,signature,...extra]=String(token||"").split(".");
    if(!encoded||!signature||extra.length) return null;
    const secret=String(env.MEDIDOCS_STORAGE_SECRET||"").trim();
    if(!secret) return null;
    const key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
    if(!await crypto.subtle.verify("HMAC",key,base64UrlToBytes(signature),enc.encode(encoded))) return null;
    const claims=JSON.parse(new TextDecoder().decode(base64UrlToBytes(encoded)));
    const now=Math.floor(Date.now()/1000);
    const parts=String(claims.documentPath||"").split("/");
    if(!Number.isSafeInteger(claims.exp)||claims.exp<=now||claims.exp>now+3600||parts.length!==8||parts[0]!=="RESOURCES_STUDYPEDIA"||parts[2]!=="semesters"||parts[4]!=="courseunits"||parts[6]!=="documents"||parts.some(p=>!p||p==="."||p===".."||/[\\\\?#]/.test(p))) return null;
    if(typeof claims.download!=="boolean"||typeof claims.filename!=="string"||!claims.filename||claims.filename.length>180) return null;
    return claims;
  } catch { return null; }
}
const contentDisposition = (filename, download) => {
  const safe=String(filename||"document").replace(/[\\\\/\\r\\n\\0]/g,"_").slice(0,180)||"document";
  const encoded=encodeURIComponent(safe).replace(/[!'()*]/g,c=>"%"+c.charCodeAt(0).toString(16).toUpperCase());
  return (download?"attachment":"inline")+"; filename*=UTF-8''"+encoded;
};

async function reserveCapacity(env, provider, bytes) {
  const row = await env.MEDIDOCS_STORAGE_DB.prepare(
    "UPDATE medidocs_storage_usage SET used_bytes = used_bytes + ?, updated_at = ? WHERE provider = ? AND used_bytes + ? <= capacity_bytes RETURNING provider, used_bytes, capacity_bytes"
  ).bind(bytes, new Date().toISOString(), provider, bytes).first();
  return row || null;
}
async function releaseCapacity(env, provider, bytes) {
  await env.MEDIDOCS_STORAGE_DB.prepare(
    "UPDATE medidocs_storage_usage SET used_bytes = MAX(0, used_bytes - ?), updated_at = ? WHERE provider = ?"
  ).bind(bytes, new Date().toISOString(), provider).run();
}
async function usage(env) {
  const result = await env.MEDIDOCS_STORAGE_DB.prepare(
    "SELECT provider, used_bytes, capacity_bytes, updated_at FROM medidocs_storage_usage ORDER BY provider"
  ).all();
  return (result.results || []).map(row => ({
    provider: row.provider,
    usedBytes: Number(row.used_bytes) || 0,
    capacityBytes: Number(row.capacity_bytes) || 0,
    availableBytes: Math.max(0, (Number(row.capacity_bytes) || 0) - (Number(row.used_bytes) || 0)),
    updatedAt: row.updated_at
  }));
}

async function signAndFetch(request, env, key, bytes) {
  const endpoint=new URL(env.B2_ENDPOINT);
  const match=endpoint.hostname.match(/^s3\.([a-z0-9-]+)\.backblazeb2\.com$/i);
  if(!match) throw new Error("Invalid Backblaze S3 endpoint.");
  const region=match[1], method=request.method;
  const path="/"+awsEncode(env.B2_BUCKET_NAME)+"/"+key.split("/").map(awsEncode).join("/");
  const target=new URL(endpoint.origin+path);
  const now=new Date();
  const amz=now.toISOString().replace(/[:-]/g,"").replace(/\.\d{3}Z$/,"Z");
  const date=amz.slice(0,8), payload=await hash(bytes||new ArrayBuffer(0));
  const canonicalHeaders="host:"+endpoint.host+"\n"+"x-amz-content-sha256:"+payload+"\n"+"x-amz-date:"+amz+"\n";
  const signed="host;x-amz-content-sha256;x-amz-date";
  const canonical=[method,path,canonicalQueryString(target),canonicalHeaders,signed,payload].join("\n");
  const scope=date+"/"+region+"/s3/aws4_request";
  const toSign=["AWS4-HMAC-SHA256",amz,scope,await hash(enc.encode(canonical))].join("\n");
  const kd=await hmac(await importHmac(enc.encode("AWS4"+env.B2_APPLICATION_KEY)),date);
  const kr=await hmac(await importHmac(kd),region);
  const ks=await hmac(await importHmac(kr),"s3");
  const signing=await importHmac(await hmac(await importHmac(ks),"aws4_request"));
  const sig=hex(await crypto.subtle.sign("HMAC",signing,enc.encode(toSign)));
  const headers=new Headers({"x-amz-date":amz,"x-amz-content-sha256":payload,
    "authorization":"AWS4-HMAC-SHA256 Credential="+env.B2_KEY_ID+"/"+scope+", SignedHeaders="+signed+", Signature="+sig});
  if(method==="PUT") headers.set("content-type",request.headers.get("content-type")||"application/octet-stream");
  const range=request.headers.get("range"); if(range&&method==="GET") headers.set("range",range);
  try { return await fetch(target,{method,headers,...(method==="PUT"?{body:bytes}:{})}); } catch(error) { const ambiguous=new Error(error?.message||"Backblaze network request failed."); ambiguous.providerOutcomeAmbiguous=true; throw ambiguous; }
}

async function uploadToB2(request, env, key, bytes) {
  const upstream=await signAndFetch(request,env,key,bytes);
  if(!upstream.ok) throw new Error("Backblaze S3 request failed with HTTP "+upstream.status+".");
  return {provider:"backblaze-b2",key,size:bytes.byteLength,etag:upstream.headers.get("etag")||""};
}
async function uploadToR2(request, env, key, bytes) {
  const object = await env.MEDIDOCS_R2.put(key, bytes, {
    httpMetadata: { contentType: request.headers.get("content-type") || "application/octet-stream" },
    customMetadata: { storageProvider: "r2", uploadedAt: new Date().toISOString() }
  });
  if (!object) throw new Error("Cloudflare R2 did not confirm the upload.");
  return {provider:"r2",key,size:object.size,etag:object.httpEtag||object.etag||""};
}
async function getFromR2(request, env, key, cacheControl="private, no-store") {
  let object;
  try {
    object = await env.MEDIDOCS_R2.get(key, request.headers.get("range") ? {range:request.headers} : {});
  } catch (error) {
    if (String(error?.message||"").includes("10039")) {
      const head = await env.MEDIDOCS_R2.head(key);
      return head ? new Response(null,{status:416,headers:{"content-range":"bytes */"+head.size,"cache-control":"private, no-store"}}) : json({success:false,error:"Object not found in Cloudflare R2."},404);
    }
    throw error;
  }
  if (!object || !object.body) return json({success:false,error:"Object not found in Cloudflare R2."},404);
  const headers = new Headers({"cache-control":cacheControl,"x-storage-provider":"r2","accept-ranges":"bytes","access-control-allow-origin":"*","access-control-expose-headers":"content-disposition,content-length,content-range,accept-ranges,etag,x-medidocs-cache"});
  object.writeHttpMetadata(headers);
  if (object.httpEtag) headers.set("etag",object.httpEtag);
  if (object.range) {
    const start=Number(object.range.offset)||0;
    const length=Number(object.range.length)||0;
    headers.set("content-length",String(length));
    headers.set("content-range","bytes "+start+"-"+(start+length-1)+"/"+object.size);
  } else {
    headers.set("content-length",String(object.size));
  }
  return new Response(object.body,{status:object.range?206:200,headers});
}


const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = (value) => Uint8Array.from(atob(value), c => c.charCodeAt(0));
async function vaultKey(env) {
  if (!env.MEDIDOCS_STORAGE_VAULT_KEY) throw new Error("Storage credential vault key is not configured.");
  const raw = unb64(env.MEDIDOCS_STORAGE_VAULT_KEY);
  if (raw.byteLength !== 32) throw new Error("Storage vault key must be 32 bytes.");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt","decrypt"]);
}
async function encryptCredentials(env, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await vaultKey(env);
  const ciphertext = await crypto.subtle.encrypt({name:"AES-GCM",iv}, key, enc.encode(JSON.stringify(value)));
  return {ciphertext:b64(ciphertext),iv:b64(iv)};
}
async function decryptCredentials(env, ciphertext, iv) {
  const key = await vaultKey(env);
  const clear = await crypto.subtle.decrypt({name:"AES-GCM",iv:unb64(iv)},key,unb64(ciphertext));
  return JSON.parse(new TextDecoder().decode(clear));
}
const makeId = () => crypto.randomUUID();
async function listRegistry(env) {
  const accounts = await env.MEDIDOCS_STORAGE_DB.prepare(
    "SELECT id,provider,label,account_email,status,priority,created_at,last_verified_at FROM medidocs_storage_accounts ORDER BY priority,created_at"
  ).all();
  const buckets = await env.MEDIDOCS_STORAGE_DB.prepare(
    "SELECT id,account_id,bucket_name,endpoint,region,capacity_bytes,used_bytes,reserved_bytes,inventory_status,inventory_object_count,inventory_bytes,inventory_checked_at,inventory_reason,enabled,priority FROM medidocs_storage_buckets ORDER BY priority,created_at"
  ).all();
  return {accounts:accounts.results||[],buckets:buckets.results||[]};
}
async function registerAccount(request,env) {
  const body=await request.json();
  const provider=String(body.provider||"").toLowerCase();
  const label=String(body.label||"").trim().slice(0,100);
  const accountEmail=String(body.accountEmail||"").trim().toLowerCase();
  const bucketName=String(body.bucketName||"").trim();
  const endpoint=String(body.endpoint||"").trim();
  const region=String(body.region||"").trim();
  const capacity=Math.floor(Number(body.capacityBytes));
  if(!["backblaze-b2","cloudflare-r2"].includes(provider)||!label||!bucketName||!Number.isSafeInteger(capacity)||capacity<=0||capacity>MAX_FREE_BUCKET_CAPACITY_BYTES)
    return json({success:false,error:"Provider, label, bucket name and capacityBytes up to the 10 GB per-bucket safety cap are required."},400);
  if(provider==="backblaze-b2"&&(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(accountEmail)||!body.keyId||!body.applicationKey||!/^https:\/\/s3\.[a-z0-9-]+\.backblazeb2\.com$/i.test(endpoint)||!region))
    return json({success:false,error:"A valid account owner email, Backblaze Key ID, Application Key, region and regional S3 endpoint are required."},400);
  if((provider==="cloudflare-r2"&&bucketName!=="medidocs-files")||(provider==="backblaze-b2"&&bucketName!=="medidocs-archive"))
    return json({success:false,error:"Only MediDocs storage buckets are allowed: medidocs-files (R2) and medidocs-archive (Backblaze B2)."},400);
  const id=makeId(), bucketId=makeId(), now=new Date().toISOString();
  let encrypted={ciphertext:null,iv:null}, fingerprint=null;
  if(provider==="backblaze-b2") {
    fingerprint=await hash(enc.encode(String(body.keyId)));
    encrypted=await encryptCredentials(env,{keyId:String(body.keyId),applicationKey:String(body.applicationKey)});
  }
  await env.MEDIDOCS_STORAGE_DB.batch([
    env.MEDIDOCS_STORAGE_DB.prepare("INSERT INTO medidocs_storage_accounts(id,provider,label,account_email,credential_ciphertext,credential_iv,credential_fingerprint,status,priority,created_at,updated_at,last_verified_at) VALUES(?,?,?,?,?,?,?, 'paused',?,?,?,NULL)")
      .bind(id,provider,label,provider==="backblaze-b2"?accountEmail:null,encrypted.ciphertext,encrypted.iv,fingerprint,Number(body.priority)||100,now,now),
    env.MEDIDOCS_STORAGE_DB.prepare("INSERT INTO medidocs_storage_buckets(id,account_id,bucket_name,endpoint,region,capacity_bytes,used_bytes,reserved_bytes,enabled,priority,created_at,updated_at) VALUES(?,?,?,?,?,?,0,0,1,?,?,?)")
      .bind(bucketId,id,bucketName,endpoint||null,region||null,capacity,Number(body.priority)||100,now,now),
    env.MEDIDOCS_STORAGE_DB.prepare("INSERT INTO medidocs_storage_events(id,event_type,account_id,bucket_id,details_json,created_at) VALUES(?,?,?,?,?,?)")
      .bind(makeId(),"account.bucket.registered",id,bucketId,JSON.stringify({provider,label,bucketName}),now)
  ]);
  return json({success:true,account:{id,provider,label,status:"paused"},bucket:{id:bucketId,bucketName,capacityBytes:capacity}},201);
}
async function selectBuckets(env, bytes, requestedBucketId) {
  const base="SELECT b.*,a.provider,a.id AS account_id,a.credential_ciphertext,a.credential_iv,a.status AS account_status FROM medidocs_storage_buckets b JOIN medidocs_storage_accounts a ON a.id=b.account_id ";
  if(requestedBucketId) {
    const result=await env.MEDIDOCS_STORAGE_DB.prepare(
      base+"WHERE b.id=? AND ((a.provider='cloudflare-r2' AND b.bucket_name='medidocs-files') OR (a.provider='backblaze-b2' AND b.bucket_name='medidocs-archive')) AND b.enabled=1 AND a.status='active' AND b.inventory_status='verified' AND b.used_bytes+b.reserved_bytes+?<=b.capacity_bytes"
    ).bind(requestedBucketId,bytes).all();
    return result.results||[];
  }
  // Atomically alternate preferred provider for each new object. Replacements
  // and thumbnails pass an explicit bucketId and stay beside their source PDF.
  await env.MEDIDOCS_STORAGE_DB.prepare(
    "CREATE TABLE IF NOT EXISTS medidocs_storage_allocator (id TEXT PRIMARY KEY, next_provider TEXT NOT NULL CHECK(next_provider IN ('cloudflare-r2','backblaze-b2')), updated_at TEXT NOT NULL)"
  ).run();
  const now=new Date().toISOString();
  await env.MEDIDOCS_STORAGE_DB.prepare(
    "INSERT OR IGNORE INTO medidocs_storage_allocator(id,next_provider,updated_at) VALUES('primary',COALESCE((SELECT CASE WHEN provider='cloudflare-r2' THEN 'backblaze-b2' ELSE 'cloudflare-r2' END FROM medidocs_storage_objects WHERE state='ready' AND visibility='private' ORDER BY created_at DESC LIMIT 1),'cloudflare-r2'),?)"
  ).bind(now).run();
  const allocation=await env.MEDIDOCS_STORAGE_DB.prepare(
    "UPDATE medidocs_storage_allocator SET next_provider=CASE WHEN next_provider='cloudflare-r2' THEN 'backblaze-b2' ELSE 'cloudflare-r2' END,updated_at=? WHERE id='primary' RETURNING next_provider"
  ).bind(now).first();
  const preferredProvider=allocation?.next_provider==='backblaze-b2'?'cloudflare-r2':'backblaze-b2';
  const result=await env.MEDIDOCS_STORAGE_DB.prepare(
    base+"WHERE ((a.provider='cloudflare-r2' AND b.bucket_name='medidocs-files') OR (a.provider='backblaze-b2' AND b.bucket_name='medidocs-archive')) AND b.enabled=1 AND a.status='active' AND b.inventory_status='verified' AND b.used_bytes+b.reserved_bytes+?<=b.capacity_bytes ORDER BY CASE WHEN a.provider=? THEN 0 ELSE 1 END,b.priority,a.priority,b.used_bytes*1.0/MAX(b.capacity_bytes,1),b.created_at"
  ).bind(bytes,preferredProvider).all();
  return result.results||[];
}
async function rollbackPendingUpload(env,existing,bucket,key,objectId,reservedBytes,previousUpdatedAt) {
  const now=new Date().toISOString();
  const transition=existing
    ? env.MEDIDOCS_STORAGE_DB.prepare("UPDATE medidocs_storage_objects SET state='ready',updated_at=?,pending_size_bytes=NULL,pending_content_type=NULL,pending_visibility=NULL,pending_reserved_bytes=0,pending_previous_updated_at=NULL WHERE id=? AND object_key=? AND state='pending' AND EXISTS (SELECT 1 FROM medidocs_storage_buckets WHERE id=?)")
        .bind(previousUpdatedAt,objectId,key,bucket.id)
    : env.MEDIDOCS_STORAGE_DB.prepare("DELETE FROM medidocs_storage_objects WHERE id=? AND object_key=? AND state='pending' AND EXISTS (SELECT 1 FROM medidocs_storage_buckets WHERE id=?)")
        .bind(objectId,key,bucket.id);
  const results=await env.MEDIDOCS_STORAGE_DB.batch([
    transition,
    env.MEDIDOCS_STORAGE_DB.prepare("UPDATE medidocs_storage_buckets SET reserved_bytes=MAX(0,reserved_bytes-?),updated_at=? WHERE id=? AND changes()=1")
      .bind(reservedBytes,now,bucket.id),
    env.MEDIDOCS_STORAGE_DB.prepare("INSERT INTO medidocs_storage_events(id,event_type,account_id,bucket_id,object_id,bytes_delta,details_json,created_at) SELECT ?,?,?,?,?,?,?,? WHERE changes()=1")
      .bind(makeId(),"object.upload.rejected",bucket.account_id,bucket.id,objectId,0,JSON.stringify({key,reason:"provider_rejected_before_acceptance"}),now)
  ]);
  return Number(results?.[0]?.meta?.changes||0)===1 && Number(results?.[1]?.meta?.changes||0)===1;
}
async function s3CompatibleFetch(method,bucket,key,credentials,body,range,queryString="") {
  const request=new Request("https://gateway.invalid/"+key,{method,headers:{"content-type":"application/octet-stream",...(range?{range}: {})}});
  const endpoint=validS3Endpoint(bucket);
  const region=bucket.region;
  const path=key ? "/"+awsEncode(bucket.bucket_name)+"/"+key.split("/").map(awsEncode).join("/") : "/"+awsEncode(bucket.bucket_name);
  const target=new URL(endpoint.origin+path+(queryString?"?"+queryString:"")), now=new Date();
  const amz=now.toISOString().replace(/[:-]/g,"").replace(/\.\d{3}Z$/,"Z"), date=amz.slice(0,8);
  const payload=await hash(body||new ArrayBuffer(0));
  const canonicalHeaders="host:"+endpoint.host+"\n"+"x-amz-content-sha256:"+payload+"\n"+"x-amz-date:"+amz+"\n";
  const signed="host;x-amz-content-sha256;x-amz-date";
  const canonical=[method,path,canonicalQueryString(target),canonicalHeaders,signed,payload].join("\n");
  const scope=date+"/"+region+"/s3/aws4_request";
  const toSign=["AWS4-HMAC-SHA256",amz,scope,await hash(enc.encode(canonical))].join("\n");
  const kd=await hmac(await importHmac(enc.encode("AWS4"+credentials.applicationKey)),date);
  const kr=await hmac(await importHmac(kd),region),ks=await hmac(await importHmac(kr),"s3");
  const signing=await importHmac(await hmac(await importHmac(ks),"aws4_request"));
  const sig=hex(await crypto.subtle.sign("HMAC",signing,enc.encode(toSign)));
  const headers=new Headers({"x-amz-date":amz,"x-amz-content-sha256":payload,"authorization":"AWS4-HMAC-SHA256 Credential="+credentials.keyId+"/"+scope+", SignedHeaders="+signed+", Signature="+sig});
  if(method==="PUT") headers.set("content-type",request.headers.get("content-type")||"application/octet-stream");
  if(range&&method==="GET") headers.set("range",range);
  try { return await fetch(target,{method,headers,...(method==="PUT"?{body}:{})}); } catch(error) { if(method!=="PUT") throw error; const ambiguous=new Error(error?.message||"Backblaze network request failed."); ambiguous.providerOutcomeAmbiguous=true; throw ambiguous; }
}

async function verifyAccount(env,accountId) {
  const row=await env.MEDIDOCS_STORAGE_DB.prepare("SELECT a.id,a.provider,a.credential_ciphertext,a.credential_iv,b.id AS bucket_id,b.bucket_name,b.endpoint,b.region FROM medidocs_storage_accounts a JOIN medidocs_storage_buckets b ON b.account_id=a.id WHERE a.id=? LIMIT 1").bind(accountId).first();
  if(!row) return json({success:false,error:"Storage account not found."},404);
  try {
    let credentials=null;
    if(row.provider==="cloudflare-r2") {
      if(!env.MEDIDOCS_R2) throw new Error("R2 binding is unavailable.");
      await env.MEDIDOCS_R2.head("__medidocs_storage_health_check__");
    } else {
      credentials=row.credential_ciphertext ? await decryptCredentials(env,row.credential_ciphertext,row.credential_iv) :
        (row.id==="b2-primary-account"&&row.bucket_id==="b2-primary-bucket"&&env.B2_KEY_ID&&env.B2_APPLICATION_KEY?{keyId:env.B2_KEY_ID,applicationKey:env.B2_APPLICATION_KEY}:null);
      if(!credentials) throw new Error("Storage credentials are unavailable.");
      const response=await s3CompatibleFetch("GET",row,"",credentials,null,null,"list-type=2&max-keys=1");
      if(!response.ok) {
        const providerBody=(await response.text()).slice(0,4096);
        const providerCode=xmlValue(providerBody,"Code")||"unknown";
        const providerMessage=xmlValue(providerBody,"Message")||"No provider message returned.";
        throw new Error("Backblaze S3 verification HTTP "+response.status+" ("+providerCode+"): "+providerMessage);
      }
    }
    const now=new Date().toISOString();
    if(row.provider==="idrive-e2") {
      const versioning=await s3CompatibleFetch("GET",row,"",credentials,null,null,"versioning");
      if(!versioning.ok) throw new Error("IDrive e2 bucket versioning check returned HTTP "+versioning.status+".");
      const versioningXml=await versioning.text();
      if(xmlValue(versioningXml,"Status").toLowerCase()!=="enabled") {
        await env.MEDIDOCS_STORAGE_DB.prepare("UPDATE medidocs_storage_accounts SET status='paused',last_verified_at=?,updated_at=? WHERE id=?").bind(now,now,accountId).run();
        return json({success:true,verified:true,accountId,status:"paused",allocationEnabled:false,reason:"Enable S3 bucket versioning in IDrive e2, then verify again. Version history is required for safe overwrite and deletion accounting."});
      }
    }
    await env.MEDIDOCS_STORAGE_DB.prepare("UPDATE medidocs_storage_accounts SET status='active',last_verified_at=?,updated_at=? WHERE id=?").bind(now,now,accountId).run();
    return json({success:true,verified:true,accountId,lastVerifiedAt:now});
  } catch(error) {
    await env.MEDIDOCS_STORAGE_DB.prepare("UPDATE medidocs_storage_accounts SET status='invalid',updated_at=? WHERE id=?").bind(new Date().toISOString(),accountId).run();
    return json({success:false,verified:false,error:error?.message||"Storage account verification failed."},400);
  }
}

async function publicAsset(request,env,url) {
  if(request.method==="OPTIONS") return new Response(null,{status:204,headers:{
    "access-control-allow-origin":"*",
    "access-control-allow-methods":"GET, HEAD, OPTIONS",
    "access-control-allow-headers":"Range, If-None-Match, If-Modified-Since",
    "access-control-max-age":"86400"
  }});
  if(!["GET","HEAD"].includes(request.method)) return json({success:false,error:"Method not allowed."},405);
  const key=validKey(url.searchParams.get("key"));
  const version=String(url.searchParams.get("v")||"");
  if(!key||!version||version.length>64) return json({success:false,error:"A valid object key and version are required."},400);

  // Check authorization state in Turso before every cache lookup. A visibility
  // downgrade or object replacement therefore blocks old cached URLs too.
  const row=await env.MEDIDOCS_STORAGE_DB.prepare(
    "SELECT o.object_key,o.provider,o.bucket_id,o.size_bytes,o.content_type,o.etag,o.updated_at,o.visibility,o.state,b.bucket_name,b.endpoint,b.region,a.credential_ciphertext,a.credential_iv FROM medidocs_storage_objects o JOIN medidocs_storage_buckets b ON b.id=o.bucket_id JOIN medidocs_storage_accounts a ON a.id=o.account_id WHERE o.object_key=? AND o.state='ready' AND o.visibility='public' AND o.updated_at=? AND b.enabled=1 AND a.status='active' LIMIT 1"
  ).bind(key,version).first();
  if(!row) return json({success:false,error:"Public asset not found."},404);

  const isRange=Boolean(request.headers.get("range"));
  const cache=globalThis.caches?.default;
  const cacheUrl=new URL(request.url);
  cacheUrl.search="";
  cacheUrl.searchParams.set("key",key);
  cacheUrl.searchParams.set("v",version);
  const cacheKey=new Request(cacheUrl.toString(),{method:"GET"});
  let cacheAvailable=Boolean(cache);
  if(request.method==="GET"&&!isRange&&cacheAvailable) {
    try {
      const cached=await cache.match(cacheKey);
      if(cached) {
        const headers=new Headers(cached.headers);
        headers.set("x-medidocs-cache","HIT");
        return new Response(cached.body,{status:cached.status,statusText:cached.statusText,headers});
      }
    } catch {
      // Cache failures must not make an otherwise readable public object unavailable.
      cacheAvailable=false;
    }
  }

  let upstream;
  const cacheControl="public, max-age=60, s-maxage=300";
  if(row.provider==="cloudflare-r2") {
    if(request.method==="HEAD") {
      const object=await env.MEDIDOCS_R2.head(key);
      if(!object) return json({success:false,error:"Public asset not found."},404);
      const headers=new Headers({"cache-control":cacheControl,"content-type":row.content_type||"application/octet-stream","content-length":String(object.size),"etag":object.httpEtag||row.etag||"","access-control-allow-origin":"*","x-medidocs-cache":"BYPASS"});
      return new Response(null,{status:200,headers});
    }
    upstream=await getFromR2(request,env,key,cacheControl);
  } else {
    const credentials=row.credential_ciphertext ? await decryptCredentials(env,row.credential_ciphertext,row.credential_iv) :
      (row.bucket_id==="b2-primary-bucket"&&env.B2_KEY_ID&&env.B2_APPLICATION_KEY?{keyId:env.B2_KEY_ID,applicationKey:env.B2_APPLICATION_KEY}:null);
    if(!credentials) return json({success:false,error:"Storage account credentials are unavailable."},503);
    const response=await s3CompatibleFetch(request.method,row,key,credentials,null,request.headers.get("range"));
    if(!response.ok) return json({success:false,error:"Public asset read failed."},response.status===404?404:502);
    const headers=new Headers({"cache-control":cacheControl,"content-type":response.headers.get("content-type")||row.content_type||"application/octet-stream","access-control-allow-origin":"*","x-medidocs-cache":"BYPASS"});
    for(const h of ["content-length","content-range","accept-ranges","etag","last-modified"]) {const v=response.headers.get(h);if(v)headers.set(h,v);}
    upstream=new Response(request.method==="HEAD"?null:response.body,{status:response.status,headers});
  }
  if(upstream.status>=400) return upstream;
  const responseHeaders=new Headers(upstream.headers);
  responseHeaders.set("cache-control",cacheControl);
  responseHeaders.set("access-control-allow-origin","*");
  responseHeaders.set("x-medidocs-cache",request.method==="GET"&&!isRange&&cacheAvailable?"MISS":"BYPASS");
  const response=new Response(request.method==="HEAD"?null:upstream.body,{status:upstream.status,statusText:upstream.statusText,headers:responseHeaders});
  if(request.method==="GET"&&!isRange&&cacheAvailable&&response.status===200) {
    try {
      await cache.put(cacheKey,response.clone());
    } catch {
      response.headers.set("x-medidocs-cache","BYPASS");
    }
  }
  return response;
}

async function beginPendingUpload(env,existing,bucket,key,bytes,request,visibility,objectId,oldSize) {
  const now=new Date().toISOString();
  const contentType=request.headers.get("content-type")||"application/octet-stream";
  const reservedBytes=Math.max(0,bytes.byteLength-oldSize);
  const pendingStatement=existing
    ? env.MEDIDOCS_STORAGE_DB.prepare(
        "UPDATE medidocs_storage_objects SET state='pending',pending_previous_updated_at=updated_at,pending_size_bytes=?,pending_content_type=?,pending_visibility=?,pending_reserved_bytes=?,updated_at=? WHERE id=? AND object_key=? AND state='ready' AND EXISTS (SELECT 1 FROM medidocs_storage_buckets b JOIN medidocs_storage_accounts a ON a.id=b.account_id WHERE b.id=? AND ((a.provider='cloudflare-r2' AND b.bucket_name='medidocs-files') OR (a.provider='backblaze-b2' AND b.bucket_name='medidocs-archive')) AND b.enabled=1 AND a.status='active' AND b.inventory_status='verified' AND b.used_bytes+b.reserved_bytes+?<=b.capacity_bytes)"
      ).bind(bytes.byteLength,contentType,visibility,reservedBytes,now,existing.id,key,bucket.id,reservedBytes)
    : env.MEDIDOCS_STORAGE_DB.prepare(
        "INSERT INTO medidocs_storage_objects(id,provider,account_id,bucket_id,object_key,size_bytes,content_type,visibility,state,created_at,updated_at,pending_size_bytes,pending_content_type,pending_visibility,pending_reserved_bytes,pending_previous_updated_at) SELECT ?,?,?,?,?,0,?,'private','pending',?,?,?,?,?,?,NULL WHERE EXISTS (SELECT 1 FROM medidocs_storage_buckets b JOIN medidocs_storage_accounts a ON a.id=b.account_id WHERE b.id=? AND ((a.provider='cloudflare-r2' AND b.bucket_name='medidocs-files') OR (a.provider='backblaze-b2' AND b.bucket_name='medidocs-archive')) AND b.enabled=1 AND a.status='active' AND b.inventory_status='verified' AND b.used_bytes+b.reserved_bytes+?<=b.capacity_bytes)"
      ).bind(objectId,bucket.provider,bucket.account_id,bucket.id,key,contentType,now,now,bytes.byteLength,contentType,visibility,reservedBytes,bucket.id,reservedBytes);
  const results=await env.MEDIDOCS_STORAGE_DB.batch([
    pendingStatement,
    env.MEDIDOCS_STORAGE_DB.prepare("UPDATE medidocs_storage_buckets SET reserved_bytes=reserved_bytes+?,updated_at=? WHERE id=? AND changes()=1")
      .bind(reservedBytes,now,bucket.id)
  ]);
  return Number(results?.[0]?.meta?.changes||0)===1 && Number(results?.[1]?.meta?.changes||0)===1;
}


async function rollbackPendingDelete(env,row,reason) {
  const now=new Date().toISOString();
  const results=await env.MEDIDOCS_STORAGE_DB.batch([
    env.MEDIDOCS_STORAGE_DB.prepare("UPDATE medidocs_storage_objects SET state='ready',pending_operation='upload',pending_previous_updated_at=NULL,updated_at=? WHERE id=? AND state='pending' AND pending_operation='delete' AND EXISTS (SELECT 1 FROM medidocs_storage_buckets WHERE id=?)")
      .bind(row.pending_previous_updated_at||row.updated_at, row.id,row.bucket_id),
    env.MEDIDOCS_STORAGE_DB.prepare("INSERT INTO medidocs_storage_events(id,event_type,account_id,bucket_id,object_id,bytes_delta,details_json,created_at) SELECT ?,?,?,?,?,?,?,? WHERE changes()=1")
      .bind(makeId(),"object.delete.rejected",row.account_id,row.bucket_id,row.id,0,JSON.stringify({key:row.object_key,reason}),now)
  ]);
  return Number(results?.[0]?.meta?.changes||0)===1;
}
async function finalizePendingDelete(env,row,reason) {
  const now=new Date().toISOString();
  const size=Number(row.size_bytes||0);
  const results=await env.MEDIDOCS_STORAGE_DB.batch([
    env.MEDIDOCS_STORAGE_DB.prepare("DELETE FROM medidocs_storage_objects WHERE id=? AND state='pending' AND pending_operation='delete' AND EXISTS (SELECT 1 FROM medidocs_storage_buckets WHERE id=?)")
      .bind(row.id,row.bucket_id),
    env.MEDIDOCS_STORAGE_DB.prepare("UPDATE medidocs_storage_buckets SET used_bytes=MAX(0,used_bytes-?),updated_at=? WHERE id=? AND changes()=1")
      .bind(size,now,row.bucket_id),
    env.MEDIDOCS_STORAGE_DB.prepare("INSERT INTO medidocs_storage_events(id,event_type,account_id,bucket_id,object_id,bytes_delta,details_json,created_at) SELECT ?,?,?,?,?,?,?,? WHERE changes()=1")
      .bind(makeId(),"object.deleted",row.account_id,row.bucket_id,row.id,-size,JSON.stringify({key:row.object_key,sizeBytes:size,reason}),now)
  ]);
  return Number(results?.[0]?.meta?.changes||0)===1 && Number(results?.[1]?.meta?.changes||0)===1;
}
async function deleteDynamicObject(env,key,providerVersionId=null) {
  const row=await env.MEDIDOCS_STORAGE_DB.prepare(
    "SELECT o.*,b.bucket_name,b.endpoint,b.region,b.inventory_scan_id,a.status AS account_status,a.credential_ciphertext,a.credential_iv FROM medidocs_storage_objects o JOIN medidocs_storage_buckets b ON b.id=o.bucket_id JOIN medidocs_storage_accounts a ON a.id=o.account_id WHERE o.object_key=? AND o.state='ready'"
  ).bind(key).first();
  if(!row) return json({success:false,error:"Ready object not found in storage ledger."},404);
  if(row.account_status!=="active") return json({success:false,error:"Storage account is not active; deletion was not started."},409);
  if(row.inventory_scan_id) return json({success:false,error:"Provider inventory is in progress; deletion is paused until the scan completes."},409);
  if(isVersionedS3Provider(row.provider)) return providerVersionId?deleteB2Version(env,row,key,providerVersionId):json({success:false,error:"Versioned S3 buckets require an exact noncurrent provider versionId; name-only deletion is disabled."},409);
  const previousVersion=row.updated_at;
  const locked=await env.MEDIDOCS_STORAGE_DB.prepare(
    "UPDATE medidocs_storage_objects SET state='pending',pending_operation='delete',pending_previous_updated_at=updated_at,updated_at=? WHERE id=? AND state='ready' AND EXISTS (SELECT 1 FROM medidocs_storage_buckets WHERE id=medidocs_storage_objects.bucket_id AND inventory_scan_id IS NULL)"
  ).bind(new Date().toISOString(),row.id).run();
  if(Number(locked?.meta?.changes||0)!==1) return json({success:false,error:"Object changed before deletion could start. Refresh its state."},409);
  row.pending_previous_updated_at=previousVersion;
  try {
    if(row.provider==="cloudflare-r2") {
      if(!env.MEDIDOCS_R2) throw new Error("Cloudflare R2 binding is unavailable.");
      await env.MEDIDOCS_R2.delete(key);
    } else {
      const credentials=row.credential_ciphertext?await decryptCredentials(env,row.credential_ciphertext,row.credential_iv):
        (row.bucket_id==="b2-primary-bucket"&&env.B2_KEY_ID&&env.B2_APPLICATION_KEY?{keyId:env.B2_KEY_ID,applicationKey:env.B2_APPLICATION_KEY}:null);
      if(!credentials) {
        const restored=await rollbackPendingDelete(env,row,"credentials_unavailable");
        return json({success:false,error:"Storage credentials are unavailable; deletion was not sent.",reconciled:restored},503);
      }
      let response;
      try { response=await s3CompatibleFetch("DELETE",row,key,credentials,null,null); }
      catch(error) { return json({success:false,error:"The provider delete outcome is ambiguous; object remains pending for reconciliation.",objectId:row.id,reconciliationRequired:true},503); }
      if(response.status!==404&&!response.ok) {
        if(response.status>=500) return json({success:false,error:"The provider delete outcome is ambiguous; object remains pending for reconciliation.",objectId:row.id,reconciliationRequired:true},503);
        const restored=await rollbackPendingDelete(env,row,"provider_rejected_http_"+response.status);
        return json({success:false,error:"Provider rejected deletion with HTTP "+response.status+".",reconciled:restored},502);
      }
    }
  } catch(error) {
    return json({success:false,error:"The provider delete outcome is ambiguous; object remains pending for reconciliation.",objectId:row.id,reconciliationRequired:true},503);
  }
  const finalized=await finalizePendingDelete(env,row,"provider_delete_confirmed");
  if(!finalized) return json({success:false,error:"Provider deletion was confirmed, but Turso finalization could not be confirmed. Reconcile this pending object.",objectId:row.id,reconciliationRequired:true},503);
  return json({success:true,deleted:true,objectId:row.id,key,sizeBytes:Number(row.size_bytes||0)});
}


async function finalizeB2VersionDelete(env,row,reason) {
  const now=new Date().toISOString();
  const results=await env.MEDIDOCS_STORAGE_DB.batch([
    env.MEDIDOCS_STORAGE_DB.prepare("UPDATE medidocs_storage_object_versions SET state='deleted',updated_at=? WHERE id=? AND state='pending_delete' AND is_latest=0").bind(now,row.id),
    env.MEDIDOCS_STORAGE_DB.prepare("UPDATE medidocs_storage_buckets SET used_bytes=MAX(0,used_bytes-?),updated_at=? WHERE id=? AND changes()=1").bind(Number(row.size_bytes||0),now,row.bucket_id),
    env.MEDIDOCS_STORAGE_DB.prepare("INSERT INTO medidocs_storage_events(id,event_type,account_id,bucket_id,object_id,bytes_delta,details_json,created_at) SELECT ?,?,?,?,?,?,?,? WHERE changes()=1").bind(makeId(),"object.version.deleted",row.account_id,row.bucket_id,row.object_id||null,-Number(row.size_bytes||0),JSON.stringify({key:row.object_key,providerVersionId:row.provider_version_id,reason}),now)
  ]);
  return Number(results?.[0]?.meta?.changes||0)===1&&Number(results?.[1]?.meta?.changes||0)===1&&Number(results?.[2]?.meta?.changes||0)===1;
}
async function rollbackB2VersionDelete(env,row,reason) {
  const now=new Date().toISOString();
  const results=await env.MEDIDOCS_STORAGE_DB.batch([
    env.MEDIDOCS_STORAGE_DB.prepare("UPDATE medidocs_storage_object_versions SET state='ready',updated_at=? WHERE id=? AND state='pending_delete' AND is_latest=0").bind(now,row.id),
    env.MEDIDOCS_STORAGE_DB.prepare("INSERT INTO medidocs_storage_events(id,event_type,account_id,bucket_id,object_id,bytes_delta,details_json,created_at) SELECT ?,?,?,?,?,?,?,? WHERE changes()=1").bind(makeId(),"object.version.delete_rejected",row.account_id,row.bucket_id,row.object_id||null,0,JSON.stringify({key:row.object_key,providerVersionId:row.provider_version_id,reason}),now)
  ]);
  return Number(results?.[0]?.meta?.changes||0)===1;
}
async function deleteB2Version(env,logicalRow,key,providerVersionId) {
  if(!providerVersionId||providerVersionId.length>1024) return json({success:false,error:"A valid exact provider versionId is required."},400);
  const row=await env.MEDIDOCS_STORAGE_DB.prepare("SELECT v.*,a.provider,b.bucket_name,b.endpoint,b.region,b.inventory_scan_id,a.status AS account_status,a.credential_ciphertext,a.credential_iv FROM medidocs_storage_object_versions v JOIN medidocs_storage_buckets b ON b.id=v.bucket_id JOIN medidocs_storage_accounts a ON a.id=b.account_id WHERE v.bucket_id=? AND v.object_key=? AND v.provider_version_id=? AND v.state='ready'").bind(logicalRow.bucket_id,key,providerVersionId).first();
  if(!row) return json({success:false,error:"Ready provider version not found in the version ledger."},404);
  if(row.account_status!=="active") return json({success:false,error:"Storage account is not active."},409);
  if(row.inventory_scan_id) return json({success:false,error:"Provider inventory is in progress; version deletion is paused."},409);
  if(Number(row.is_latest)===1) return json({success:false,error:"The latest B2 version cannot be deleted through historical-version cleanup."},409);
  let credentials;
  try {
    credentials=row.credential_ciphertext?await decryptCredentials(env,row.credential_ciphertext,row.credential_iv):(row.bucket_id==="b2-primary-bucket"&&env.B2_KEY_ID&&env.B2_APPLICATION_KEY?{keyId:env.B2_KEY_ID,applicationKey:env.B2_APPLICATION_KEY}:null);
  } catch {
    return json({success:false,error:"Backblaze credentials could not be decrypted; deletion was not sent."},503);
  }
  if(!credentials) return json({success:false,error:"Backblaze credentials are unavailable; deletion was not sent."},503);
  const locked=await env.MEDIDOCS_STORAGE_DB.prepare("UPDATE medidocs_storage_object_versions SET state='pending_delete',updated_at=? WHERE id=? AND state='ready' AND is_latest=0 AND EXISTS (SELECT 1 FROM medidocs_storage_buckets WHERE id=? AND inventory_scan_id IS NULL)").bind(new Date().toISOString(),row.id,row.bucket_id).run();
  if(Number(locked?.meta?.changes||0)!==1) return json({success:false,error:"Provider version changed before deletion could start. Refresh its state."},409);
  let response;
  try { response=await s3CompatibleFetch("DELETE",row,key,credentials,null,null,"versionId="+encodeURIComponent(providerVersionId)); }
  catch { return json({success:false,error:"The exact-version delete outcome is ambiguous; version bytes remain charged and require reconciliation.",versionRecordId:row.id,reconciliationRequired:true},503); }
  if(response.status!==404&&!response.ok) {
    if(response.status>=500) return json({success:false,error:"The exact-version delete outcome is ambiguous; version bytes remain charged and require reconciliation.",versionRecordId:row.id,reconciliationRequired:true},503);
    const restored=await rollbackB2VersionDelete(env,row,"provider_rejected_http_"+response.status);
    return json({success:false,error:"Backblaze rejected exact-version deletion with HTTP "+response.status+".",reconciled:restored},502);
  }
  const finalized=await finalizeB2VersionDelete(env,row,"provider_delete_confirmed");
  if(!finalized) return json({success:false,error:"Provider version deletion was confirmed, but Turso accounting could not be finalized. Reconcile this version.",versionRecordId:row.id,reconciliationRequired:true},503);
  return json({success:true,deleted:true,versionRecordId:row.id,providerVersionId,sizeBytes:Number(row.size_bytes||0)});
}
async function reconcileB2VersionDelete(request,env) {
  if(request.method==="GET") {
    const rows=await env.MEDIDOCS_STORAGE_DB.prepare("SELECT id,bucket_id,object_id,object_key,provider_version_id,size_bytes,updated_at FROM medidocs_storage_object_versions WHERE state='pending_delete' ORDER BY updated_at LIMIT 200").all();
    return json({success:true,pendingVersions:rows.results||[]});
  }
  if(request.method!=="POST") return json({success:false,error:"Method not allowed."},405);
  const body=await request.json(),id=String(body.versionRecordId||"");
  if(!id) return json({success:false,error:"versionRecordId is required."},400);
  const row=await env.MEDIDOCS_STORAGE_DB.prepare("SELECT v.*,a.provider,b.bucket_name,b.endpoint,b.region,a.status AS account_status,a.credential_ciphertext,a.credential_iv FROM medidocs_storage_object_versions v JOIN medidocs_storage_buckets b ON b.id=v.bucket_id JOIN medidocs_storage_accounts a ON a.id=b.account_id WHERE v.id=? AND v.state='pending_delete' AND v.is_latest=0").bind(id).first();
  if(!row) return json({success:false,error:"Pending historical version deletion not found."},404);
  const credentials=row.credential_ciphertext?await decryptCredentials(env,row.credential_ciphertext,row.credential_iv):(row.bucket_id==="b2-primary-bucket"&&env.B2_KEY_ID&&env.B2_APPLICATION_KEY?{keyId:env.B2_KEY_ID,applicationKey:env.B2_APPLICATION_KEY}:null);
  if(!credentials) return json({success:false,error:"Backblaze credentials are unavailable; pending state and bytes are unchanged."},503);
  let head;
  try { head=await s3CompatibleFetch("HEAD",row,row.object_key,credentials,null,null,"versionId="+encodeURIComponent(row.provider_version_id)); }
  catch { return json({success:false,error:"Provider version state is ambiguous; pending state and bytes are unchanged."},503); }
  if(head.status===404) {
    const finalized=await finalizeB2VersionDelete(env,row,"reconciliation_head_absent");
    return finalized?json({success:true,action:"delete_finalized",versionRecordId:id}):json({success:false,error:"Concurrent version state change; refresh pending version list."},409);
  }
  if(head.ok) {
    const restored=await rollbackB2VersionDelete(env,row,"reconciliation_head_present");
    return restored?json({success:true,action:"delete_rolled_back",versionRecordId:id}):json({success:false,error:"Concurrent version state change; refresh pending version list."},409);
  }
  return json({success:false,error:"Provider HEAD did not establish whether the exact version exists; pending state and bytes are unchanged.",providerStatus:head.status},503);
}

async function dynamicObject(request,env,url) {
  const key=validKey(url.searchParams.get("key"));
  if(!key) return json({success:false,error:"A valid object key is required."},400);
  const documentPath=String(url.searchParams.get("documentPath")||"").trim();
  const replaceKey=validKey(url.searchParams.get("replaceKey"));
  if(documentPath && (documentPath.length>1024 || !documentPath.startsWith("RESOURCES_STUDYPEDIA/") || documentPath.split("/").some(part=>!part || part==="." || part===".."))) return json({success:false,error:"A valid MediDocs document path is required."},400);
  if(url.searchParams.has("replaceKey") && (!replaceKey || !documentPath || replaceKey===key)) return json({success:false,error:"A valid, different prior object key and document path are required for replacement."},400);
  if(request.method==="PUT") {
    const length=Number(request.headers.get("content-length")||0);
    if(length>MAX_BYTES) return json({success:false,error:"Maximum upload size is 50 MB."},413);
    const bytes=await request.arrayBuffer();
    if(!bytes.byteLength||bytes.byteLength>MAX_BYTES) return json({success:false,error:"Upload must be non-empty and no larger than 50 MB."},413);

    const existing=await env.MEDIDOCS_STORAGE_DB.prepare(
      "SELECT id,provider,account_id,bucket_id,size_bytes,state,updated_at FROM medidocs_storage_objects WHERE object_key=? LIMIT 1"
    ).bind(key).first();
    if(existing?.state==="pending") return json({success:false,error:"This object is already being updated. Retry shortly."},409);
    if(existing) return json({success:false,error:"Storage object keys are immutable. Use a new unique key for every replacement."},409);
    let previous=null;
    if(replaceKey) {
      previous=await env.MEDIDOCS_STORAGE_DB.prepare(
        "SELECT id,provider,account_id,bucket_id,size_bytes,state,visibility,document_path FROM medidocs_storage_objects WHERE object_key=? LIMIT 1"
      ).bind(replaceKey).first();
      if(!previous || previous.state!=="ready" || previous.visibility!=="private" || previous.document_path!==documentPath) return json({success:false,error:"The previous document object is not ready or is not linked to this document. Refresh the document before replacing it."},409);
      const bucketState=await env.MEDIDOCS_STORAGE_DB.prepare("SELECT inventory_scan_id FROM medidocs_storage_buckets WHERE id=?").bind(previous.bucket_id).first();
      if(bucketState?.inventory_scan_id) return json({success:false,error:"Storage inventory is running for this bucket. Retry replacement after it completes."},409);
    }
    if(documentPath && !previous) {
      const linked=await env.MEDIDOCS_STORAGE_DB.prepare(
        "SELECT id,object_key FROM medidocs_storage_objects WHERE document_path=? AND visibility='private' AND state='ready' LIMIT 1"
      ).bind(documentPath).first();
      if(linked) return json({success:false,error:"This document already has a managed storage object. Refresh its current storage key before replacing it.",existingObjectId:linked.id},409);
    }
    const oldSize=0;
    const usageDelta=bytes.byteLength;
    const reserveBytes=bytes.byteLength;
    const buckets=await selectBuckets(env,reserveBytes,previous?.bucket_id||url.searchParams.get("bucketId"));
    if(!buckets.length) return json({success:false,error:"No enabled registered bucket has sufficient free capacity for this upload."},507);

    const attempts=[];
    const objectId=makeId();
    let locked=false;
    for(const bucket of buckets) {
      let began;
      try {
        began=await beginPendingUpload(env,existing,bucket,key,bytes,request,url.searchParams.get("visibility")==="public"?"public":"private",objectId,oldSize);
      } catch(error) {
        // The Turso batch is atomic: pending metadata and its reservation either
        // both committed or neither did. Read the object state to distinguish a
        // uniqueness race from a committed batch whose response was lost.
        let current=null;
        try {
          current=await env.MEDIDOCS_STORAGE_DB.prepare("SELECT state FROM medidocs_storage_objects WHERE object_key=? LIMIT 1").bind(key).first();
        } catch {}
        if(current&&current.state!=="pending") return json({success:false,error:"An upload for this object already started or completed. Check its current version before retrying."},409);
        return json({success:false,error:"Unable to confirm the upload reservation state. Check this same object key before retrying; do not use a different key.",objectId,reconciliationRequired:Boolean(current)},503);
      }
      if(!began) {
        if(existing) return json({success:false,error:"This object changed or its bucket capacity was reserved concurrently. Retry the request."},409);
        attempts.push(bucket.bucket_name+": capacity was concurrently reserved.");
        continue;
      }
      locked=true;

      let uploaded=false;
      let providerOutcomeAmbiguous=false;
      try {
        let result;
        if(bucket.provider==="cloudflare-r2") {
          if(!env.MEDIDOCS_R2) throw new Error("Cloudflare R2 binding is unavailable.");
          // R2 put failures can occur after the provider accepted the object.
          providerOutcomeAmbiguous=true;
          const object=await env.MEDIDOCS_R2.put(key,bytes,{httpMetadata:{contentType:request.headers.get("content-type")||"application/octet-stream"}});
          if(!object) throw new Error("R2 did not confirm the upload.");
          result={etag:object.httpEtag||object.etag||""};
        } else {
          const credentials=bucket.credential_ciphertext ? await decryptCredentials(env,bucket.credential_ciphertext,bucket.credential_iv) :
            (bucket.id==="b2-primary-bucket"&&env.B2_KEY_ID&&env.B2_APPLICATION_KEY?{keyId:env.B2_KEY_ID,applicationKey:env.B2_APPLICATION_KEY}:null);
          if(!credentials) throw new Error("Storage account credentials are unavailable.");
          if(bucket.provider==="idrive-e2") {
            const versioning=await s3CompatibleFetch("GET",bucket,"",credentials,null,null,"versioning");
            if(!versioning.ok || xmlValue(await versioning.text(),"Status").toLowerCase()!=="enabled") throw new Error("IDrive e2 bucket versioning is not enabled; upload was not sent.");
          }
          providerOutcomeAmbiguous=true;
          const upstream=await s3CompatibleFetch("PUT",bucket,key,credentials,bytes);
          if(!upstream.ok) {
            providerOutcomeAmbiguous=upstream.status>=500;
            throw new Error("B2 upload returned HTTP "+upstream.status);
          }
          const providerVersionId=upstream.headers.get("x-amz-version-id");
          if(!providerVersionId) throw new Error("B2 accepted the upload but did not return x-amz-version-id; version-ledger reconciliation is required.");
          result={etag:upstream.headers.get("etag")||"",providerVersionId};
          providerOutcomeAmbiguous=false;
        }
        uploaded=true;

        const now=new Date().toISOString();
        const finalizeStatements=[];
        if(previous) finalizeStatements.push(
          env.MEDIDOCS_STORAGE_DB.prepare(
            "UPDATE medidocs_storage_objects SET document_path=NULL,updated_at=? WHERE id=? AND object_key=? AND document_path=? AND state='ready' AND bucket_id=? AND EXISTS (SELECT 1 FROM medidocs_storage_buckets WHERE id=? AND inventory_scan_id IS NULL)"
          ).bind(now,previous.id,replaceKey,documentPath,previous.bucket_id,previous.bucket_id)
        );
        finalizeStatements.push(
          env.MEDIDOCS_STORAGE_DB.prepare(
            "UPDATE medidocs_storage_objects SET provider=?,account_id=?,bucket_id=?,size_bytes=?,content_type=?,etag=?,visibility=?,document_path=?,state='ready',updated_at=?,pending_size_bytes=NULL,pending_content_type=NULL,pending_visibility=NULL,pending_reserved_bytes=0,pending_previous_updated_at=NULL WHERE object_key=? AND state='pending' AND EXISTS (SELECT 1 FROM medidocs_storage_buckets WHERE id=?)"+(previous?" AND changes()=1":"")
          ).bind(bucket.provider,bucket.account_id,bucket.id,bytes.byteLength,request.headers.get("content-type")||"application/octet-stream",result.etag,url.searchParams.get("visibility")==="public"?"public":"private",documentPath||null,now,key,bucket.id),
          env.MEDIDOCS_STORAGE_DB.prepare(
            "UPDATE medidocs_storage_buckets SET reserved_bytes=MAX(0,reserved_bytes-?),used_bytes=MAX(0,used_bytes+?),updated_at=? WHERE id=? AND changes()=1"
          ).bind(reserveBytes,usageDelta,now,bucket.id),
          env.MEDIDOCS_STORAGE_DB.prepare(
            "INSERT INTO medidocs_storage_events(id,event_type,account_id,bucket_id,object_id,bytes_delta,details_json,created_at) SELECT ?,?,?,?,?,?,?,? WHERE changes()=1"
          ).bind(makeId(),previous?"object.replaced":(existing?"object.overwritten":"object.uploaded"),bucket.account_id,bucket.id,objectId,usageDelta,JSON.stringify({key,previousKey:replaceKey||null,previousObjectId:previous?.id||null,previousSizeBytes:oldSize,newSizeBytes:bytes.byteLength,previousObjectRetained:Boolean(previous)}),now)
        );
        if(isVersionedS3Provider(bucket.provider)) finalizeStatements.push(
          env.MEDIDOCS_STORAGE_DB.prepare(
            "INSERT INTO medidocs_storage_object_versions(id,bucket_id,object_id,object_key,provider_version_id,size_bytes,etag,is_latest,is_delete_marker,last_modified,state,created_at,updated_at) SELECT ?,?,?,?,?,?,?,1,0,NULL,'ready',?,? WHERE changes()=1"
          ).bind(makeId(),bucket.id,objectId,key,result.providerVersionId,bytes.byteLength,result.etag||null,now,now)
        );
        const finalized=await env.MEDIDOCS_STORAGE_DB.batch(finalizeStatements);
        const offset=previous?1:0;
        if((previous&&Number(finalized?.[0]?.meta?.changes||0)!==1)||Number(finalized?.[offset]?.meta?.changes||0)!==1||Number(finalized?.[offset+1]?.meta?.changes||0)!==1||(isVersionedS3Provider(bucket.provider)&&Number(finalized?.[offset+3]?.meta?.changes||0)!==1)) return json({success:false,error:"The provider accepted the upload, but document replacement or version-ledger finalization was not fully committed. The object remains under reconciliation; do not retry with a different key.",objectId,reconciliationRequired:true},503);
        const isPublic=url.searchParams.get("visibility")==="public";
        const assetUrl=new URL("/v2/public-assets",url.origin);
        assetUrl.searchParams.set("key",key);
        assetUrl.searchParams.set("v",now);
        return json({success:true,provider:bucket.provider,accountId:bucket.account_id,bucketId:bucket.id,key,size:bytes.byteLength,etag:result.etag,...(result.providerVersionId?{providerVersionId:result.providerVersionId}:{}),objectId,overwritten:false,replaced:Boolean(previous),previousObjectId:previous?.id||null,previousObjectRetained:Boolean(previous),version:now,...(isPublic?{publicUrl:assetUrl.toString()}: {})},201);
      } catch(error) {
        // If the provider accepted the object but Turso failed, leave the pending
        // record and reservation intact for reconciliation rather than lying
        // about capacity or making the object appear readable prematurely.
        if(uploaded||providerOutcomeAmbiguous||error?.providerOutcomeAmbiguous) return json({success:false,error:"The provider may have accepted this upload; the object remains pending and its reservation is retained for reconciliation. Do not retry with a different key.",objectId,reconciliationRequired:true},503);
        try {
          const rolledBack=await rollbackPendingUpload(env,existing,bucket,key,objectId,reserveBytes,existing?.updated_at);
          if(!rolledBack) return json({success:false,error:"The provider rejected the upload, but another operation changed its pending state. Check reconciliation before retrying.",objectId},409);
        } catch {
          return json({success:false,error:"The provider rejected the upload, but Turso cleanup could not be confirmed. Inspect this object in reconciliation before retrying.",objectId,reconciliationRequired:true},503);
        }
        locked=false;
        attempts.push(bucket.bucket_name+": "+(error?.message||"upload failed"));
        if(existing) break;
      }
    }
    if(locked) return json({success:false,error:"The object remains pending and requires storage reconciliation.",objectId},503);
    return json({success:false,error:"Upload failed on all eligible storage buckets.",details:attempts},507);
  }
  if(request.method==="DELETE") return deleteDynamicObject(env,key,url.searchParams.get("versionId"));
  if(request.method==="GET") {
    const row=await env.MEDIDOCS_STORAGE_DB.prepare(
      "SELECT o.*,b.bucket_name,b.endpoint,b.region,a.credential_ciphertext,a.credential_iv,a.provider AS account_provider FROM medidocs_storage_objects o JOIN medidocs_storage_buckets b ON b.id=o.bucket_id JOIN medidocs_storage_accounts a ON a.id=o.account_id WHERE o.object_key=? AND o.state='ready' AND (? IS NULL OR o.id=?)"
    ).bind(key,url.searchParams.get("objectId")||null,url.searchParams.get("objectId")||null).first();
    if(!row) return json({success:false,error:"Object not found in storage ledger."},404);
    if(row.provider==="cloudflare-r2") return getFromR2(request,env,key);
    const credentials=row.credential_ciphertext ? await decryptCredentials(env,row.credential_ciphertext,row.credential_iv) :
      (row.bucket_id==="b2-primary-bucket"&&env.B2_KEY_ID&&env.B2_APPLICATION_KEY?{keyId:env.B2_KEY_ID,applicationKey:env.B2_APPLICATION_KEY}:null);
    if(!credentials) return json({success:false,error:"Storage account credentials are unavailable."},503);
    const upstream=await s3CompatibleFetch("GET",row,key,credentials,null,request.headers.get("range"));
    if(!upstream.ok) return json({success:false,error:"S3-compatible provider read returned HTTP "+upstream.status},upstream.status===404?404:502);
    const headers=new Headers({"cache-control":"private, no-store","content-type":upstream.headers.get("content-type")||row.content_type,"x-storage-provider":row.provider,"access-control-allow-origin":"*","access-control-expose-headers":"content-disposition,content-length,content-range,accept-ranges,etag,x-medidocs-cache"});
    for(const h of ["content-length","content-range","accept-ranges","etag","last-modified"]) {const v=upstream.headers.get(h);if(v)headers.set(h,v);}
    return new Response(upstream.body,{status:upstream.status,headers});
  }
  return json({success:false,error:"Method not allowed."},405);
}



function decodeXml(value) {
  return String(value||"").replace(/&#x([0-9a-f]+);/gi,(_,n)=>String.fromCodePoint(parseInt(n,16)))
    .replace(/&#([0-9]+);/g,(_,n)=>String.fromCodePoint(Number(n)))
    .replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,"&");
}
function xmlValue(xml,name) {
  const match=String(xml||"").match(new RegExp("<"+name+"(?:\\s[^>]*)?>([\\s\\S]*?)</"+name+">","i"));
  return match?decodeXml(match[1].trim()):"";
}
async function providerInventoryPage(env,bucket,credentials,cursor) {
  if(bucket.provider==="cloudflare-r2") {
    if(!env.MEDIDOCS_R2) throw new Error("R2 binding is unavailable.");
    const page=await env.MEDIDOCS_R2.list({limit:1000,...(cursor?{cursor}: {})});
    const objects=page.objects||[];
    const bytes=objects.reduce((sum,item)=>sum+Number(item.size||0),0);
    if(page.truncated&&!page.cursor) throw new Error("R2 returned an incomplete inventory pagination cursor.");
    if(!Number.isSafeInteger(bytes)||bytes<0) throw new Error("R2 returned invalid object sizes during inventory.");
    return {count:objects.length,bytes,truncated:Boolean(page.truncated),cursor:page.truncated?page.cursor:null};
  }
  const marker=cursor?JSON.parse(cursor):{};
  const parts=["max-keys=1000","versions="];
  if(marker.keyMarker) parts.push("key-marker="+encodeURIComponent(marker.keyMarker));
  if(marker.versionIdMarker) parts.push("version-id-marker="+encodeURIComponent(marker.versionIdMarker));
  parts.sort((a,b)=>a.split("=")[0].localeCompare(b.split("=")[0]));
  const response=await s3CompatibleFetch("GET",bucket,"",credentials,null,null,parts.join("&"));
  if(!response.ok) throw new Error("Backblaze version inventory returned HTTP "+response.status+".");
  const xml=await response.text();
  const entries=[];
  for(const match of xml.matchAll(/<(Version|DeleteMarker)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi)) {
    const body=match[2];
    const isDeleteMarker=match[1].toLowerCase()==="deletemarker";
    const key=xmlValue(body,"Key");
    const versionId=xmlValue(body,"VersionId");
    if(!key||!versionId) throw new Error("Backblaze returned a version entry without an object key or version ID.");
    const size=isDeleteMarker?0:Number(xmlValue(body,"Size"));
    if(!Number.isSafeInteger(size)||size<0) throw new Error("Backblaze returned an invalid version size.");
    entries.push({key,versionId,size,etag:xmlValue(body,"ETag").replace(/^"|"$/g,""),isLatest:xmlValue(body,"IsLatest").toLowerCase()==="true",isDeleteMarker,lastModified:xmlValue(body,"LastModified")||null});
  }
  const count=entries.length;
  const bytes=entries.reduce((sum,item)=>sum+item.size,0);
  const truncated=xmlValue(xml,"IsTruncated").toLowerCase()==="true";
  const nextKey=xmlValue(xml,"NextKeyMarker");
  const nextVersion=xmlValue(xml,"NextVersionIdMarker");
  if(truncated&&(!nextKey||!nextVersion)) throw new Error("Backblaze returned an incomplete version pagination cursor.");
  return {count,bytes,entries,truncated,cursor:truncated?JSON.stringify({keyMarker:nextKey,versionIdMarker:nextVersion}):null};
}
async function inventoryBucket(request,env) {
  if(request.method!=="POST") return json({success:false,error:"Method not allowed."},405);
  const body=await request.json();
  const bucketId=String(body.bucketId||"");
  const action=String(body.action||"");
  if(!bucketId||!["start","continue"].includes(action)) return json({success:false,error:"bucketId and action (start or continue) are required."},400);
  let row=await env.MEDIDOCS_STORAGE_DB.prepare(
    "SELECT b.*,a.provider,a.status AS account_status,a.credential_ciphertext,a.credential_iv FROM medidocs_storage_buckets b JOIN medidocs_storage_accounts a ON a.id=b.account_id WHERE b.id=?"
  ).bind(bucketId).first();
  if(!row) return json({success:false,error:"Storage bucket not found."},404);
  if(row.account_status!=="active"||!row.enabled) return json({success:false,error:"Only enabled buckets on active accounts can be inventoried."},409);
  if(action==="start") {
    const pending=await env.MEDIDOCS_STORAGE_DB.prepare("SELECT (SELECT COUNT(*) FROM medidocs_storage_objects WHERE bucket_id=? AND state='pending')+(SELECT COUNT(*) FROM medidocs_storage_object_versions WHERE bucket_id=? AND state='pending_delete') AS count").bind(bucketId,bucketId).first();
    if(Number(pending?.count||0)>0||Number(row.reserved_bytes||0)>0) return json({success:false,error:"Resolve pending uploads and reservations before starting provider inventory."},409);
    const scanId=makeId(), now=new Date().toISOString();
    const started=await env.MEDIDOCS_STORAGE_DB.prepare(
      "UPDATE medidocs_storage_buckets SET inventory_status='pending',inventory_object_count=0,inventory_bytes=0,inventory_checked_at=NULL,inventory_reason='Provider inventory scan in progress',inventory_scan_id=?,inventory_scan_cursor=NULL,inventory_scan_object_count=0,inventory_scan_bytes=0,inventory_scan_started_at=?,updated_at=? WHERE id=? AND enabled=1 AND reserved_bytes=0 AND NOT EXISTS (SELECT 1 FROM medidocs_storage_objects WHERE bucket_id=? AND state='pending') AND NOT EXISTS (SELECT 1 FROM medidocs_storage_object_versions WHERE bucket_id=? AND state='pending_delete')"
    ).bind(scanId,now,now,bucketId,bucketId,bucketId).run();
    if(Number(started?.meta?.changes||0)!==1) return json({success:false,error:"Bucket changed before inventory scan could start. Refresh registry state."},409);
    row={...row,inventory_scan_id:scanId,inventory_scan_cursor:null,inventory_scan_object_count:0,inventory_scan_bytes:0};
  } else if(!body.scanId||body.scanId!==row.inventory_scan_id) {
    return json({success:false,error:"Inventory scan ID is stale or no scan is active. Refresh the bucket and start a new scan."},409);
  }
  let credentials=null;
  if(isVersionedS3Provider(row.provider)) {
    credentials=row.credential_ciphertext?await decryptCredentials(env,row.credential_ciphertext,row.credential_iv):
      (row.id==="b2-primary-bucket"&&env.B2_KEY_ID&&env.B2_APPLICATION_KEY?{keyId:env.B2_KEY_ID,applicationKey:env.B2_APPLICATION_KEY}:null);
    if(!credentials) return json({success:false,error:"Backblaze credentials are unavailable for inventory."},503);
  }
  let page;
  try { page=await providerInventoryPage(env,row,credentials,row.inventory_scan_cursor); }
  catch(error) { return json({success:false,error:error?.message||"Provider inventory page failed.",scanId:row.inventory_scan_id,retryable:true},502); }
  const totalCount=Number(row.inventory_scan_object_count||0)+page.count;
  const totalBytes=Number(row.inventory_scan_bytes||0)+page.bytes;
  if(!Number.isSafeInteger(totalCount)||!Number.isSafeInteger(totalBytes)||totalCount<0||totalBytes<0) return json({success:false,error:"Provider inventory totals exceeded safe accounting limits; bucket remains unavailable."},409);
  const now=new Date().toISOString();
  if(page.truncated) {
    const statements=[];
    if(isVersionedS3Provider(row.provider)) {
      for(let offset=0;offset<page.entries.length;offset+=80) {
        const chunk=page.entries.slice(offset,offset+80);
        const values=chunk.map(()=>"(?,?,?,?,?,?,?,?,?)").join(",");
        const args=[];
        for(const entry of chunk) args.push(row.inventory_scan_id,bucketId,entry.key,entry.versionId,entry.size,entry.etag||null,entry.isLatest?1:0,entry.isDeleteMarker?1:0,entry.lastModified);
        statements.push(env.MEDIDOCS_STORAGE_DB.prepare(
          "INSERT INTO medidocs_storage_version_inventory(scan_id,bucket_id,object_key,provider_version_id,size_bytes,etag,is_latest,is_delete_marker,last_modified) VALUES "+values+" ON CONFLICT(scan_id,bucket_id,object_key,provider_version_id) DO NOTHING"
        ).bind(...args));
      }
    }
    statements.push(env.MEDIDOCS_STORAGE_DB.prepare(
      "UPDATE medidocs_storage_buckets SET inventory_scan_cursor=?,inventory_scan_object_count=?,inventory_scan_bytes=?,inventory_reason='Provider inventory scan in progress',updated_at=? WHERE id=? AND inventory_scan_id=? AND inventory_scan_cursor IS ?"
    ).bind(page.cursor,totalCount,totalBytes,now,bucketId,row.inventory_scan_id,row.inventory_scan_cursor??null));
    const results=await env.MEDIDOCS_STORAGE_DB.batch(statements);
    const cursorResult=results?.[results.length-1];
    if(Number(cursorResult?.meta?.changes||0)!==1) return json({success:false,error:"Inventory page was superseded by another scan request. Refresh state."},409);
    return json({success:true,complete:false,scanId:row.inventory_scan_id,pageObjects:page.count,totalObjects:totalCount,totalBytes,nextAction:"continue"});
  }
  let finalCursor=row.inventory_scan_cursor??null;
  if(isVersionedS3Provider(row.provider)) {
    const statements=[];
    for(let offset=0;offset<page.entries.length;offset+=80) {
      const chunk=page.entries.slice(offset,offset+80);
      const values=chunk.map(()=>"(?,?,?,?,?,?,?,?,?)").join(",");
      const args=[];
      for(const entry of chunk) args.push(row.inventory_scan_id,bucketId,entry.key,entry.versionId,entry.size,entry.etag||null,entry.isLatest?1:0,entry.isDeleteMarker?1:0,entry.lastModified);
      statements.push(env.MEDIDOCS_STORAGE_DB.prepare(
        "INSERT INTO medidocs_storage_version_inventory(scan_id,bucket_id,object_key,provider_version_id,size_bytes,etag,is_latest,is_delete_marker,last_modified) VALUES "+values+" ON CONFLICT(scan_id,bucket_id,object_key,provider_version_id) DO NOTHING"
      ).bind(...args));
    }
    finalCursor="__finalizing__";
    statements.push(env.MEDIDOCS_STORAGE_DB.prepare(
      "UPDATE medidocs_storage_buckets SET inventory_scan_cursor=?,inventory_scan_object_count=?,inventory_scan_bytes=?,updated_at=? WHERE id=? AND inventory_scan_id=? AND inventory_scan_cursor IS ?"
    ).bind(finalCursor,totalCount,totalBytes,now,bucketId,row.inventory_scan_id,row.inventory_scan_cursor??null));
    const staged=await env.MEDIDOCS_STORAGE_DB.batch(statements);
    if(Number(staged?.[staged.length-1]?.meta?.changes||0)!==1) return json({success:false,error:"Final inventory page was superseded by another scan request. Refresh state."},409);
  }
  let ledger,matched,reason,details;
  if(isVersionedS3Provider(row.provider)) {
    const exact=await env.MEDIDOCS_STORAGE_DB.prepare(
      "SELECT (SELECT COUNT(*) FROM medidocs_storage_version_inventory WHERE scan_id=? AND bucket_id=?) AS provider_count,(SELECT COALESCE(SUM(size_bytes),0) FROM medidocs_storage_version_inventory WHERE scan_id=? AND bucket_id=?) AS provider_bytes,(SELECT COUNT(*) FROM medidocs_storage_object_versions WHERE bucket_id=? AND state IN ('ready','pending_delete')) AS ledger_count,(SELECT COALESCE(SUM(size_bytes),0) FROM medidocs_storage_object_versions WHERE bucket_id=? AND state IN ('ready','pending_delete')) AS ledger_bytes,(SELECT COUNT(*) FROM medidocs_storage_version_inventory p LEFT JOIN medidocs_storage_object_versions l ON l.bucket_id=p.bucket_id AND l.object_key=p.object_key AND l.provider_version_id=p.provider_version_id AND l.state IN ('ready','pending_delete') WHERE p.scan_id=? AND p.bucket_id=? AND (l.provider_version_id IS NULL OR l.size_bytes<>p.size_bytes OR l.is_delete_marker<>p.is_delete_marker)) AS provider_only_or_different,(SELECT COUNT(*) FROM medidocs_storage_object_versions l LEFT JOIN medidocs_storage_version_inventory p ON p.scan_id=? AND p.bucket_id=l.bucket_id AND p.object_key=l.object_key AND p.provider_version_id=l.provider_version_id WHERE l.bucket_id=? AND l.state IN ('ready','pending_delete') AND p.provider_version_id IS NULL) AS ledger_only"
    ).bind(row.inventory_scan_id,bucketId,row.inventory_scan_id,bucketId,bucketId,bucketId,row.inventory_scan_id,bucketId,row.inventory_scan_id,bucketId).first();
    ledger={object_count:Number(exact?.ledger_count||0),bytes:Number(exact?.ledger_bytes||0),pending_count:0};
    const providerCount=Number(exact?.provider_count||0),providerBytes=Number(exact?.provider_bytes||0);
    const pending=await env.MEDIDOCS_STORAGE_DB.prepare("SELECT COUNT(*) AS count FROM medidocs_storage_objects WHERE bucket_id=? AND state='pending'").bind(bucketId).first();
    const pendingCount=Number(pending?.count||0);
    matched=pendingCount===0&&providerCount===ledger.object_count&&providerBytes===ledger.bytes&&Number(exact?.provider_only_or_different||0)===0&&Number(exact?.ledger_only||0)===0&&providerCount===totalCount&&providerBytes===totalBytes;
    reason=matched?"Provider version inventory exactly matches the durable B2 version ledger.":`B2 version inventory mismatch: provider versions=${providerCount}, bytes=${providerBytes}; ledger versions=${ledger.object_count}, bytes=${ledger.bytes}; provider-only/different=${Number(exact?.provider_only_or_different||0)}, ledger-only=${Number(exact?.ledger_only||0)}, pending=${pendingCount}.`;
    details={provider:row.provider,objectCount:providerCount,bytes:providerBytes,ledgerObjectCount:ledger.object_count,ledgerBytes:ledger.bytes,providerOnlyOrDifferent:Number(exact?.provider_only_or_different||0),ledgerOnly:Number(exact?.ledger_only||0),pendingCount};
  } else {
    ledger=await env.MEDIDOCS_STORAGE_DB.prepare(
      "SELECT COUNT(*) AS object_count,COALESCE(SUM(size_bytes),0) AS bytes,SUM(CASE WHEN state='pending' THEN 1 ELSE 0 END) AS pending_count FROM medidocs_storage_objects WHERE bucket_id=? AND state IN ('ready','pending')"
    ).bind(bucketId).first();
    const ledgerCount=Number(ledger?.object_count||0),ledgerBytes=Number(ledger?.bytes||0),pendingCount=Number(ledger?.pending_count||0);
    matched=pendingCount===0&&totalCount===ledgerCount&&totalBytes===ledgerBytes;
    reason=matched?"Provider inventory matches ready Turso object registry.":`Inventory mismatch: provider objects=${totalCount}, bytes=${totalBytes}; Turso objects=${ledgerCount}, bytes=${ledgerBytes}, pending=${pendingCount}.`;
    details={provider:row.provider,objectCount:totalCount,bytes:totalBytes,ledgerObjectCount:ledgerCount,ledgerBytes,pendingCount};
  }
  const results=await env.MEDIDOCS_STORAGE_DB.batch([
    env.MEDIDOCS_STORAGE_DB.prepare(
      "UPDATE medidocs_storage_buckets SET inventory_status=?,inventory_object_count=?,inventory_bytes=?,inventory_checked_at=?,inventory_reason=?,inventory_scan_id=NULL,inventory_scan_cursor=NULL,inventory_scan_object_count=?,inventory_scan_bytes=?,inventory_scan_started_at=NULL,updated_at=? WHERE id=? AND inventory_scan_id=? AND inventory_scan_cursor IS ?"
    ).bind(matched?"verified":"stale",totalCount,totalBytes,now,reason,totalCount,totalBytes,now,bucketId,row.inventory_scan_id,finalCursor),
    env.MEDIDOCS_STORAGE_DB.prepare(
      "INSERT INTO medidocs_storage_events(id,event_type,account_id,bucket_id,bytes_delta,details_json,created_at) SELECT ?,?,?,?,?,?,? WHERE changes()=1"
    ).bind(makeId(),matched?"bucket.inventory.verified":"bucket.inventory.mismatch",row.account_id,bucketId,0,JSON.stringify(details),now)
  ]);
  if(Number(results?.[0]?.meta?.changes||0)!==1) return json({success:false,error:"Inventory scan was superseded before finalization. Refresh bucket state."},409);
  return json({success:true,complete:true,verified:matched,scanId:row.inventory_scan_id,provider:{objectCount:totalCount,bytes:totalBytes},ledger:isVersionedS3Provider(row.provider)?ledger:{objectCount:Number(ledger?.object_count||0),bytes:Number(ledger?.bytes||0),pendingCount:Number(ledger?.pending_count||0)},reason});
}

async function reconcilePending(request,env) {
  if(request.method==="GET") {
    const rows=await env.MEDIDOCS_STORAGE_DB.prepare(
      "SELECT o.id,o.object_key,o.provider,o.account_id,o.bucket_id,o.size_bytes,o.pending_operation,o.pending_size_bytes,o.pending_content_type,o.pending_visibility,o.pending_reserved_bytes,o.pending_previous_updated_at,o.updated_at,b.bucket_name FROM medidocs_storage_objects o JOIN medidocs_storage_buckets b ON b.id=o.bucket_id WHERE o.state='pending' ORDER BY o.updated_at"
    ).all();
    return json({success:true,pending:rows.results||[]});
  }
  if(request.method!=="POST") return json({success:false,error:"Method not allowed."},405);
  const body=await request.json();
  const objectId=String(body.objectId||"");
  const action=String(body.action||"");
  if(!objectId||!["finalize","rollback"].includes(action)) return json({success:false,error:"objectId and action (finalize or rollback) are required."},400);
  const row=await env.MEDIDOCS_STORAGE_DB.prepare(
    "SELECT o.*,b.bucket_name,b.endpoint,b.region,a.credential_ciphertext,a.credential_iv FROM medidocs_storage_objects o JOIN medidocs_storage_buckets b ON b.id=o.bucket_id JOIN medidocs_storage_accounts a ON a.id=o.account_id WHERE o.id=? AND o.state='pending'"
  ).bind(objectId).first();
  if(!row) return json({success:false,error:"Pending object not found."},404);

  let providerExists=false, providerSize=null, providerEtag="";
  if(row.provider==="cloudflare-r2") {
    const head=await env.MEDIDOCS_R2.head(row.object_key);
    if(head) { providerExists=true; providerSize=Number(head.size); providerEtag=head.httpEtag||head.etag||""; }
  } else {
    const credentials=row.credential_ciphertext ? await decryptCredentials(env,row.credential_ciphertext,row.credential_iv) :
      (row.bucket_id==="b2-primary-bucket"&&env.B2_KEY_ID&&env.B2_APPLICATION_KEY?{keyId:env.B2_KEY_ID,applicationKey:env.B2_APPLICATION_KEY}:null);
    if(!credentials) return json({success:false,error:"Storage account credentials are unavailable for reconciliation."},503);
    const head=await s3CompatibleFetch("HEAD",row, row.object_key,credentials,null);
    if(head.status===404) providerExists=false;
    else if(!head.ok) return json({success:false,error:"Provider HEAD check returned HTTP "+head.status+"; pending state was retained."},502);
    else { providerExists=true; providerSize=Number(head.headers.get("content-length")||0); providerEtag=head.headers.get("etag")||""; }
  }

  if(row.pending_operation==="delete") {
    if(action==="finalize") {
      if(providerExists) return json({success:false,error:"Provider still contains the object; deletion cannot be finalized. Use rollback to restore the ready ledger row."},409);
      const finalized=await finalizePendingDelete(env,row,"reconciled_provider_object_absent");
      if(!finalized) return json({success:false,error:"Pending deletion changed during reconciliation; refresh the pending-object list."},409);
      return json({success:true,action:"delete_finalized",objectId,sizeBytes:Number(row.size_bytes||0)});
    }
    if(!providerExists) return json({success:false,error:"Provider object is absent; deletion cannot be rolled back to a ready object."},409);
    const restored=await rollbackPendingDelete(env,row,"reconciled_provider_object_present");
    if(!restored) return json({success:false,error:"Pending deletion changed during reconciliation; refresh the pending-object list."},409);
    return json({success:true,action:"delete_rolled_back",objectId});
  }

  const oldSize=Number(row.size_bytes||0);
  const intendedSize=Number(row.pending_size_bytes);
  const reserved=Number(row.pending_reserved_bytes||0);
  if(!Number.isSafeInteger(intendedSize)||intendedSize<=0) return json({success:false,error:"Pending upload metadata is incomplete; manual investigation is required."},409);

  if(action==="finalize") {
    if(!providerExists||providerSize!==intendedSize) return json({success:false,error:"Provider object does not match the pending upload size; pending state was retained.",providerExists,providerSize,intendedSize},409);
    if(oldSize===intendedSize&&(!body.confirmSameSizeOverwrite||String(body.reason||"").trim().length<12)) return json({success:false,error:"Same-size overwrite cannot be distinguished by HEAD metadata alone. Verify the provider object, then retry with confirmSameSizeOverwrite=true and a reason of at least 12 characters.",providerSize,intendedSize},409);
    const now=new Date().toISOString();
    const visibility=row.pending_visibility==="public"?"public":"private";
    const results=await env.MEDIDOCS_STORAGE_DB.batch([
      env.MEDIDOCS_STORAGE_DB.prepare("UPDATE medidocs_storage_objects SET size_bytes=?,content_type=?,etag=?,visibility=?,state='ready',updated_at=?,pending_size_bytes=NULL,pending_content_type=NULL,pending_visibility=NULL,pending_reserved_bytes=0,pending_previous_updated_at=NULL WHERE id=? AND state='pending' AND EXISTS (SELECT 1 FROM medidocs_storage_buckets WHERE id=?)")
        .bind(intendedSize,row.pending_content_type||"application/octet-stream",providerEtag,visibility,now,objectId,row.bucket_id),
      env.MEDIDOCS_STORAGE_DB.prepare("UPDATE medidocs_storage_buckets SET reserved_bytes=MAX(0,reserved_bytes-?),used_bytes=MAX(0,used_bytes+?),updated_at=? WHERE id=? AND changes()=1")
        .bind(reserved,intendedSize-oldSize,now,row.bucket_id),
      env.MEDIDOCS_STORAGE_DB.prepare("INSERT INTO medidocs_storage_events(id,event_type,account_id,bucket_id,object_id,bytes_delta,details_json,created_at) SELECT ?,?,?,?,?,?,?,? WHERE changes()=1")
        .bind(makeId(),"object.upload.reconciled",row.account_id,row.bucket_id,objectId,intendedSize-oldSize,JSON.stringify({key:row.object_key,providerSize,action:"finalize",operatorReason:String(body.reason||"").trim()||null,confirmedSameSizeOverwrite:oldSize===intendedSize}),now)
    ]);
    if(Number(results?.[0]?.meta?.changes||0)!==1||Number(results?.[1]?.meta?.changes||0)!==1) return json({success:false,error:"Pending object changed during reconciliation; no reservation was released. Refresh the pending-object list."},409);
    return json({success:true,action:"finalized",objectId,size:intendedSize,visibility,version:now});
  }

  if(!providerExists) {
    if(oldSize>0) return json({success:false,error:"Existing provider object is missing; automatic rollback is unsafe. Pending state was retained."},409);
  } else if(oldSize>0&&providerSize===oldSize&&providerSize!==intendedSize) {
    // The provider still has the previous object, so the overwrite did not take effect.
  } else if(oldSize===intendedSize&&providerSize===oldSize&&body.confirmProviderRejected===true&&String(body.reason||"").trim().length>=12) {
    // Same-size writes cannot be distinguished by size; require explicit operator attestation.
  } else {
    return json({success:false,error:"Provider object state is ambiguous; rollback was refused and pending state was retained.",providerExists,providerSize,oldSize,intendedSize},409);
  }

  const now=new Date().toISOString();
  if(oldSize>0) {
    if(!row.pending_previous_updated_at) return json({success:false,error:"Previous object version metadata is missing; rollback was refused."},409);
    const results=await env.MEDIDOCS_STORAGE_DB.batch([
      env.MEDIDOCS_STORAGE_DB.prepare("UPDATE medidocs_storage_objects SET state='ready',updated_at=?,pending_size_bytes=NULL,pending_content_type=NULL,pending_visibility=NULL,pending_reserved_bytes=0,pending_previous_updated_at=NULL WHERE id=? AND state='pending' AND EXISTS (SELECT 1 FROM medidocs_storage_buckets WHERE id=?)")
        .bind(row.pending_previous_updated_at,objectId,row.bucket_id),
      env.MEDIDOCS_STORAGE_DB.prepare("UPDATE medidocs_storage_buckets SET reserved_bytes=MAX(0,reserved_bytes-?),updated_at=? WHERE id=? AND changes()=1")
        .bind(reserved,now,row.bucket_id),
      env.MEDIDOCS_STORAGE_DB.prepare("INSERT INTO medidocs_storage_events(id,event_type,account_id,bucket_id,object_id,bytes_delta,details_json,created_at) SELECT ?,?,?,?,?,?,?,? WHERE changes()=1")
        .bind(makeId(),"object.upload.reconciled_rollback",row.account_id,row.bucket_id,objectId,0,JSON.stringify({key:row.object_key,providerSize,action:"rollback",operatorReason:String(body.reason||"").trim()||null,confirmedProviderRejected:body.confirmProviderRejected===true}),now)
    ]);
    if(Number(results?.[0]?.meta?.changes||0)!==1||Number(results?.[1]?.meta?.changes||0)!==1) return json({success:false,error:"Pending object changed during reconciliation; no reservation was released. Refresh the pending-object list."},409);
  } else {
    const results=await env.MEDIDOCS_STORAGE_DB.batch([
      env.MEDIDOCS_STORAGE_DB.prepare("DELETE FROM medidocs_storage_objects WHERE id=? AND state='pending' AND EXISTS (SELECT 1 FROM medidocs_storage_buckets WHERE id=?)").bind(objectId,row.bucket_id),
      env.MEDIDOCS_STORAGE_DB.prepare("UPDATE medidocs_storage_buckets SET reserved_bytes=MAX(0,reserved_bytes-?),updated_at=? WHERE id=? AND changes()=1").bind(reserved,now,row.bucket_id),
      env.MEDIDOCS_STORAGE_DB.prepare("INSERT INTO medidocs_storage_events(id,event_type,account_id,bucket_id,object_id,bytes_delta,details_json,created_at) SELECT ?,?,?,?,?,?,?,? WHERE changes()=1")
        .bind(makeId(),"object.upload.reconciled_rollback",row.account_id,row.bucket_id,objectId,0,JSON.stringify({key:row.object_key,providerSize,action:"rollback"}),now)
    ]);
    if(Number(results?.[0]?.meta?.changes||0)!==1||Number(results?.[1]?.meta?.changes||0)!==1) return json({success:false,error:"Pending object changed during reconciliation; no reservation was released. Refresh the pending-object list."},409);
  }
  return json({success:true,action:"rolled_back",objectId});
}

export default {
  async fetch(request,bindings) {
    const url=new URL(request.url);
    const tursoConfigured=Boolean(bindings.TURSO_DATABASE_URL&&bindings.TURSO_AUTH_TOKEN);
    if(url.pathname==="/health"&&request.method==="GET") {
      const base={
        service:"medidocs-storage-gateway",
        r2BucketConfigured:!!bindings.MEDIDOCS_R2,
        d1LedgerConfigured:false,
        tursoLedgerConfigured:tursoConfigured,
        backblazeConfigured:!!(bindings.B2_BUCKET_NAME&&bindings.B2_ENDPOINT&&bindings.B2_KEY_ID&&bindings.B2_APPLICATION_KEY),
        serviceAuthenticationConfigured:!!bindings.MEDIDOCS_STORAGE_SECRET,
        credentialVaultConfigured:!!bindings.MEDIDOCS_STORAGE_VAULT_KEY
      };
      if(!tursoConfigured) return json({...base,status:"degraded",tursoConnectionHealthy:false},503);
      try {
        const healthClient=createClient({url:bindings.TURSO_DATABASE_URL,authToken:bindings.TURSO_AUTH_TOKEN});
        const probe=await healthClient.execute("SELECT 1 AS ok");
        const healthy=Number(probe.rows[0]?.ok)===1;
        return json({...base,status:healthy?"ready":"degraded",tursoConnectionHealthy:healthy},healthy?200:503);
      } catch {
        return json({...base,status:"degraded",tursoConnectionHealthy:false},503);
      }
    }
    // The staging Worker may share the existing production Turso database for
    // connectivity verification only. Keep every non-health route disabled there.
    if(bindings.MEDIDOCS_STAGING_READ_ONLY==="true") {
      return json({success:false,error:"Staging Worker is restricted to read-only health checks."},503);
    }
    if(!tursoConfigured) return json({success:false,error:"Turso ledger credentials are not configured."},503);
    const libsql=createClient({url:bindings.TURSO_DATABASE_URL,authToken:bindings.TURSO_AUTH_TOKEN});
    const env={...bindings,MEDIDOCS_STORAGE_DB:createD1Adapter(libsql)};
    if(url.pathname==="/v1/admin/document-object"&&request.method==="GET") {
      const auth=request.headers.get("authorization")||"";
      if(!env.MEDIDOCS_STORAGE_SECRET||!equal(auth.startsWith("Bearer ")?auth.slice(7):"",env.MEDIDOCS_STORAGE_SECRET)) return json({success:false,error:"Unauthorized."},401);
      const documentPath=String(url.searchParams.get("documentPath")||"").trim();
      const parts=documentPath.split("/");
      if(parts.length!==8||parts[0]!=="RESOURCES_STUDYPEDIA"||parts[2]!=="semesters"||parts[4]!=="courseunits"||parts[6]!=="documents"||parts.some(part=>!part||part==="."||part===".."||part.includes("\\\\"))) return json({success:false,error:"A valid MediDocs document path is required."},400);
      try {
        const row=await env.MEDIDOCS_STORAGE_DB.prepare("SELECT id,object_key,provider,bucket_id,size_bytes,state,updated_at FROM medidocs_storage_objects WHERE document_path=? AND visibility='private' AND state='ready' ORDER BY updated_at DESC LIMIT 1").bind(documentPath).first();
        return row?json({success:true,objectId:row.id,key:row.object_key,provider:row.provider,bucketId:row.bucket_id,sizeBytes:Number(row.size_bytes)||0,updatedAt:row.updated_at}):json({success:false,error:"No ready managed storage object is linked to this document."},404);
      } catch(error) { return json({success:false,error:"Unable to resolve the current managed document object."},503); }
    }
    if(url.pathname==="/v1/admin/inventory") {
      const auth=request.headers.get("authorization")||"";
      if(!env.MEDIDOCS_STORAGE_SECRET||!equal(auth.startsWith("Bearer ")?auth.slice(7):"",env.MEDIDOCS_STORAGE_SECRET)) return json({success:false,error:"Unauthorized."},401);
      try { return await inventoryBucket(request,env); } catch(e) { return json({success:false,error:e?.message||"Provider inventory failed."},502); }
    }
    if(url.pathname==="/v1/admin/version-deletion") {
      const auth=request.headers.get("authorization")||"";
      if(!env.MEDIDOCS_STORAGE_SECRET||!equal(auth.startsWith("Bearer ")?auth.slice(7):"",env.MEDIDOCS_STORAGE_SECRET)) return json({success:false,error:"Unauthorized."},401);
      try { return await reconcileB2VersionDelete(request,env); } catch(e) { return json({success:false,error:e?.message||"B2 version deletion reconciliation failed."},502); }
    }
    if(url.pathname==="/v1/admin/reconciliation") {
      const auth=request.headers.get("authorization")||"";
      if(!env.MEDIDOCS_STORAGE_SECRET||!equal(auth.startsWith("Bearer ")?auth.slice(7):"",env.MEDIDOCS_STORAGE_SECRET)) return json({success:false,error:"Unauthorized."},401);
      try { return await reconcilePending(request,env); } catch(e) { return json({success:false,error:e?.message||"Storage reconciliation failed."},502); }
    }
    if(url.pathname==="/v1/admin/registry"&&request.method==="GET") {
      const auth=request.headers.get("authorization")||"";
      if(!env.MEDIDOCS_STORAGE_SECRET||!equal(auth.startsWith("Bearer ")?auth.slice(7):"",env.MEDIDOCS_STORAGE_SECRET)) return json({success:false,error:"Unauthorized."},401);
      try { return json({success:true,...await listRegistry(env)}); } catch(e) { return json({success:false,error:"Storage registry unavailable."},503); }
    }
    const verifyMatch=url.pathname.match(/^\/v1\/admin\/accounts\/([a-zA-Z0-9-]{1,80})\/verify$/i);
    if(verifyMatch&&request.method==="POST") {
      const auth=request.headers.get("authorization")||"";
      if(!env.MEDIDOCS_STORAGE_SECRET||!equal(auth.startsWith("Bearer ")?auth.slice(7):"",env.MEDIDOCS_STORAGE_SECRET)) return json({success:false,error:"Unauthorized."},401);
      try { return await verifyAccount(env,verifyMatch[1]); } catch(e) { return json({success:false,error:e?.message||"Verification failed."},400); }
    }
    if(url.pathname==="/v1/admin/accounts"&&request.method==="POST") {
      const auth=request.headers.get("authorization")||"";
      if(!env.MEDIDOCS_STORAGE_SECRET||!equal(auth.startsWith("Bearer ")?auth.slice(7):"",env.MEDIDOCS_STORAGE_SECRET)) return json({success:false,error:"Unauthorized."},401);
      try { return await registerAccount(request,env); } catch(e) { return json({success:false,error:e?.message||"Account registration failed."},400); }
    }
    if(url.pathname==="/v2/document-access"&&request.method==="POST") {
      const auth=request.headers.get("authorization")||"";
      if(!env.MEDIDOCS_STORAGE_SECRET||!equal(auth.startsWith("Bearer ")?auth.slice(7):"",env.MEDIDOCS_STORAGE_SECRET)) return json({success:false,allowed:false,error:"Unauthorized."},401);
      try {
        const body=await request.json();
        const uid=String(body.uid||"");
        const documentPath=String(body.documentPath||"");
        const parts=documentPath.split("/");
        if(!/^[A-Za-z0-9_-]{1,180}$/.test(uid)||parts.length!==8||parts[0]!=="RESOURCES_STUDYPEDIA"||parts[2]!=="semesters"||parts[4]!=="courseunits"||parts[6]!=="documents"||parts.some(p=>!p||p==="."||p===".."||p.includes("\\"))) return json({success:false,allowed:false,error:"Invalid document access selector."},400);
        const docRow=await env.MEDIDOCS_STORAGE_DB.prepare("SELECT data_json FROM firestore_documents WHERE path=?").bind(documentPath).first();
        if(!docRow) return json({success:false,allowed:false,error:"This document is no longer available."},404);
        const document=JSON.parse(docRow.data_json||"{}");
        if(String(document.status||"").toLowerCase()==="deleted") return json({success:false,allowed:false,error:"This document is no longer available."},404);
        const profileRow=await env.MEDIDOCS_STORAGE_DB.prepare("SELECT data_json FROM firestore_documents WHERE path=?").bind("users/"+uid).first();
        if(!profileRow) return json({success:false,allowed:false,error:"Your MediDocs account profile could not be verified."},403);
        const profile=JSON.parse(profileRow.data_json||"{}");
        if(profile.banned===true) return json({success:false,allowed:false,error:"This account is not permitted to access documents."},403);
        const expiry=profile.subscriptionExpiry?Date.parse(profile.subscriptionExpiry):NaN;
        const active=profile.subscriptionApproved===true&&profile.subscriptionStatus==="active"&&(!profile.subscriptionExpiry||(Number.isFinite(expiry)&&expiry>Date.now()));
        if(String(document.status||"free").toLowerCase()==="premium"&&!active) return json({success:false,allowed:false,error:"An active subscription is required for this premium document."},403);
        if(active) return json({success:true,allowed:true,source:"turso",subscription:true});
        const existing=await env.MEDIDOCS_STORAGE_DB.prepare("SELECT 1 AS found FROM medidocs_document_access WHERE user_uid=? AND document_path=?").bind(uid,documentPath).first();
        if(existing) return json({success:true,allowed:true,source:"turso",alreadyViewed:true});
        const now=new Date().toISOString(), nowMs=Date.now();
        const results=await env.MEDIDOCS_STORAGE_DB.batch([
          env.MEDIDOCS_STORAGE_DB.prepare("INSERT OR IGNORE INTO medidocs_document_access(user_uid,document_path,viewed_at) SELECT ?,?,? WHERE COALESCE((SELECT CAST(json_extract(data_json,'$.freeDocumentViewCount') AS INTEGER) FROM firestore_documents WHERE path=?),0)<3 AND EXISTS(SELECT 1 FROM firestore_documents WHERE path=?)").bind(uid,documentPath,now,"users/"+uid,"users/"+uid),
          env.MEDIDOCS_STORAGE_DB.prepare("UPDATE firestore_documents SET data_json=json_set(data_json,'$.freeDocumentViewCount',COALESCE(CAST(json_extract(data_json,'$.freeDocumentViewCount') AS INTEGER),0)+1,'$.freeDocumentLastViewedAt',?),updated_at_ms=? WHERE path=? AND changes()=1").bind(now,nowMs,"users/"+uid)
        ]);
        if(Number(results?.[0]?.meta?.changes||0)===1) return json({success:true,allowed:true,source:"turso",alreadyViewed:false});
        const raced=await env.MEDIDOCS_STORAGE_DB.prepare("SELECT 1 AS found FROM medidocs_document_access WHERE user_uid=? AND document_path=?").bind(uid,documentPath).first();
        if(raced) return json({success:true,allowed:true,source:"turso",alreadyViewed:true});
        return json({success:false,allowed:false,error:"Your three free document views have been used. An active subscription is required to continue."},429);
      } catch(error) { return json({success:false,allowed:false,error:error?.message||"Document access could not be verified."},502); }
    }
    if(url.pathname==="/v2/public-assets") {
      try { return await publicAsset(request,env,url); } catch(e) { return json({success:false,error:e?.message||"Public asset delivery failed."},502); }
    }
    if(url.pathname==="/v2/document") {
      if(request.method==="OPTIONS") return new Response(null,{status:204,headers:{"access-control-allow-origin":"*","access-control-allow-methods":"GET,HEAD,OPTIONS","access-control-allow-headers":"authorization,range","access-control-max-age":"86400"}});
      const auth=request.headers.get("authorization")||"";
      const serviceAuthorized=Boolean(env.MEDIDOCS_STORAGE_SECRET&&equal(auth.startsWith("Bearer ")?auth.slice(7):"",env.MEDIDOCS_STORAGE_SECRET));
      const deliveryClaims=serviceAuthorized?null:await verifyDocumentDeliveryToken(env,url.searchParams.get("token"));
      if(!serviceAuthorized&&!deliveryClaims) return json({success:false,error:"Unauthorized or expired document delivery link.",authDiagnostic:{secretConfigured:Boolean(env.MEDIDOCS_STORAGE_SECRET),authorizationHeaderPresent:Boolean(auth),bearerSchemePresent:auth.startsWith("Bearer "),bearerCredentialPresent:auth.startsWith("Bearer ")&&auth.length>7}},401);
      if(request.method!=="GET") return json({success:false,error:"Method not allowed."},405);
      const documentPath=String(deliveryClaims?.documentPath||url.searchParams.get("documentPath")||"");
      if(!documentPath||documentPath.length>1024||documentPath.split("/").some(part=>!part||part==="."||part===".."||/[\\\\?#]/.test(part))) return json({success:false,error:"A valid document path is required."},400);
      try {
        const row=await env.MEDIDOCS_STORAGE_DB.prepare("SELECT id,object_key,updated_at FROM medidocs_storage_objects WHERE document_path=? AND state='ready' AND visibility='private' ORDER BY updated_at DESC LIMIT 1").bind(documentPath).first();
        if(!row?.id||!row?.object_key) return json({success:false,error:"Private document is not registered in the storage ledger."},404);

        // Express verifies Firebase identity, subscription eligibility, and free-view
        // accounting before issuing a short-lived signed CDN URL. Service-authenticated
        // internal reads remain supported. Re-read Turso on every request before cache lookup
        // so stale entries cannot outlive a Turso change.
        const isRange=Boolean(request.headers.get("range"));
        const cache=globalThis.caches?.default;
        const cacheUrl=new URL("/__medidocs_private_document_cache",url.origin);
        cacheUrl.searchParams.set("path",documentPath);
        cacheUrl.searchParams.set("objectId",row.id);
        cacheUrl.searchParams.set("version",String(row.updated_at||""));
        const disposition=deliveryClaims?contentDisposition(deliveryClaims.filename,deliveryClaims.download):"";
        if(disposition) cacheUrl.searchParams.set("disposition",disposition);
        const cacheKey=new Request(cacheUrl.toString(),{method:"GET"});
        if(request.method==="GET"&&!isRange&&cache) {
          try {
            const cached=await cache.match(cacheKey);
            if(cached) {
              const headers=new Headers(cached.headers);
              headers.set("cache-control","private, no-store");
              headers.set("x-medidocs-cache","HIT");
              headers.set("access-control-allow-origin","*");
              headers.set("access-control-expose-headers","content-disposition,content-length,content-range,accept-ranges,etag,x-medidocs-cache");
              if(disposition) headers.set("content-disposition",disposition);
              return new Response(cached.body,{status:cached.status,statusText:cached.statusText,headers});
            }
          } catch {
            // Cache failures must never block authorized document delivery.
          }
        }

        const objectUrl=new URL("/v2/object",url.origin);
        objectUrl.searchParams.set("key",row.object_key);
        objectUrl.searchParams.set("objectId",row.id);
        const response=await dynamicObject(new Request(objectUrl.toString(),{method:"GET",headers:request.headers}),env,objectUrl);
        if(request.method!=="GET"||isRange||!cache||!response.ok) {
          const headers=new Headers(response.headers);
          headers.set("cache-control","private, no-store");
          headers.set("access-control-allow-origin","*");
          headers.set("access-control-expose-headers","content-disposition,content-length,content-range,accept-ranges,etag,x-medidocs-cache");
          headers.set("x-medidocs-cache","BYPASS");
          return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
        }
        const cacheHeaders=new Headers(response.headers);
        cacheHeaders.set("cache-control","public, max-age=0, s-maxage=300");
        cacheHeaders.set("x-medidocs-cache","MISS");
        try {
          await cache.put(cacheKey,new Response(response.clone().body,{status:response.status,statusText:response.statusText,headers:cacheHeaders}));
        } catch {
          // A cache write failure is non-fatal; return the authorized origin stream.
        }
        const clientHeaders=new Headers(response.headers);
        clientHeaders.set("cache-control","private, no-store");
        clientHeaders.set("access-control-allow-origin","*");
        clientHeaders.set("access-control-expose-headers","content-disposition,content-length,content-range,accept-ranges,etag,x-medidocs-cache");
        clientHeaders.set("x-medidocs-cache","MISS");
        return new Response(response.body,{status:response.status,statusText:response.statusText,headers:clientHeaders});
      } catch(e) { return json({success:false,error:e?.message||"Private document delivery failed."},502); }
    }
    if(url.pathname==="/v2/object") {
      const auth=request.headers.get("authorization")||"";
      if(!env.MEDIDOCS_STORAGE_SECRET||!equal(auth.startsWith("Bearer ")?auth.slice(7):"",env.MEDIDOCS_STORAGE_SECRET)) return json({success:false,error:"Unauthorized."},401);
      try { return await dynamicObject(request,env,url); } catch(e) { return json({success:false,error:e?.message||"Storage operation failed."},502); }
    }
    if(url.pathname!=="/v1/object"&&! (url.pathname==="/v1/usage"&&request.method==="GET")) return json({success:false,error:"Not found."},404);
    const auth=request.headers.get("authorization")||"";
    if(!env.MEDIDOCS_STORAGE_SECRET||!equal(auth.startsWith("Bearer ")?auth.slice(7):"",env.MEDIDOCS_STORAGE_SECRET)) return json({success:false,error:"Unauthorized."},401);
    if(url.pathname==="/v1/usage") {
      try { return json({success:true,providers:await usage(env)}); }
      catch(e) { return json({success:false,error:"Storage usage ledger is unavailable."},503); }
    }
    if(!["GET","PUT"].includes(request.method)) return json({success:false,error:"Method not allowed."},405);
    const key=validKey(url.searchParams.get("key")); if(!key) return json({success:false,error:"A valid object key is required."},400);
    const provider=String(url.searchParams.get("provider")||"backblaze-b2").toLowerCase();
    if(request.method==="GET") {
      try {
        if(provider==="r2") return await getFromR2(request,env,key);
        if(provider!=="backblaze-b2") return json({success:false,error:"Unsupported storage provider."},400);
        const upstream=await signAndFetch(request,env,key,new ArrayBuffer(0));
        if(!upstream.ok) return json({success:false,error:upstream.status===404?"Object not found in Backblaze.":"Backblaze S3 request failed with HTTP "+upstream.status+"."},upstream.status===404?404:502);
        const headers=new Headers({"cache-control":"private, no-store","content-type":upstream.headers.get("content-type")||"application/octet-stream","x-storage-provider":"backblaze-b2"});
        for(const h of ["content-length","content-range","accept-ranges","etag","last-modified"]) { const v=upstream.headers.get(h); if(v) headers.set(h,v); }
        return new Response(upstream.body,{status:upstream.status,headers});
      } catch(e) { return json({success:false,error:e?.message||"Storage read failed."},502); }
    }
    if(request.method==="PUT") {
      if(!env.MEDIDOCS_STORAGE_DB) return json({success:false,error:"Storage usage ledger is not configured."},503);
      const length=Number(request.headers.get("content-length")||0);
      if(length>MAX_BYTES) return json({success:false,error:"Maximum upload size is 50 MB."},413);
      const bytes=await request.arrayBuffer();
      if(!bytes.byteLength||bytes.byteLength>MAX_BYTES) return json({success:false,error:"Upload must be non-empty and no larger than 50 MB."},413);
      const attempts=[];
      if(env.MEDIDOCS_R2) {
        const reservation=await reserveCapacity(env,"r2",bytes.byteLength);
        if(reservation) {
          try { return json({success:true,...await uploadToR2(request,env,key,bytes)},201); }
          catch(e) { await releaseCapacity(env,"r2",bytes.byteLength); attempts.push("R2: "+(e?.message||"upload failed")); }
        } else attempts.push("R2 free allocation is full.");
      }
      if(env.B2_KEY_ID&&env.B2_APPLICATION_KEY&&env.B2_BUCKET_NAME&&env.B2_ENDPOINT) {
        const reservation=await reserveCapacity(env,"backblaze-b2",bytes.byteLength);
        if(reservation) {
          try { return json({success:true,...await uploadToB2(request,env,key,bytes)},201); }
          catch(e) { await releaseCapacity(env,"backblaze-b2",bytes.byteLength); attempts.push("Backblaze: "+(e?.message||"upload failed")); }
        } else attempts.push("Backblaze free allocation is full.");
      }
      return json({success:false,error:"No free storage capacity is currently available.",details:attempts},507);
    }
  }
};

export { validS3Endpoint, isVersionedS3Provider, s3CompatibleFetch, verifyAccount, providerInventoryPage };