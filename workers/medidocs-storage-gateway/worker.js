const enc = new TextEncoder();
const MAX_BYTES = 25 * 1024 * 1024;
const R2_CAPACITY_BYTES = 9500000000;
const B2_CAPACITY_BYTES = 9500000000;
const json = (data, status=200) => new Response(JSON.stringify(data), {status, headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
const hex = b => [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("");
const hash = async v => hex(await crypto.subtle.digest("SHA-256", v));
const hmac = (k,v) => crypto.subtle.sign("HMAC", k, enc.encode(v));
const importHmac = raw => crypto.subtle.importKey("raw", raw, {name:"HMAC",hash:"SHA-256"}, false, ["sign"]);
const awsEncode = s => encodeURIComponent(s).replace(/[!'()*]/g,c=>"%"+c.charCodeAt(0).toString(16).toUpperCase());
const equal = (a,b) => { a=enc.encode(String(a||"")); b=enc.encode(String(b||"")); let d=a.length^b.length; for(let i=0;i<Math.max(a.length,b.length);i++) d|=(a[i]||0)^(b[i]||0); return d===0; };
const validKey = s => { const k=String(s||""); return k.startsWith("documents/") && k.length<=1024 && !k.includes("\\") && !/[\u0000-\u001f\u007f]/.test(k) && k.split("/").every(p=>p && p!=="." && p!=="..") ? k : ""; };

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
  const canonical=[method,path,"",canonicalHeaders,signed,payload].join("\n");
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
  return fetch(target,{method,headers,...(method==="PUT"?{body:bytes}:{})});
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
async function getFromR2(request, env, key) {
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
  const headers = new Headers({"cache-control":"private, no-store","x-storage-provider":"r2","accept-ranges":"bytes"});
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

export default {
  async fetch(request,env) {
    const url=new URL(request.url);
    if(url.pathname==="/health"&&request.method==="GET") return json({
      service:"medidocs-storage-gateway",status:"ready",
      r2BucketConfigured:!!env.MEDIDOCS_R2,
      d1LedgerConfigured:!!env.MEDIDOCS_STORAGE_DB,
      backblazeConfigured:!!(env.B2_BUCKET_NAME&&env.B2_ENDPOINT&&env.B2_KEY_ID&&env.B2_APPLICATION_KEY),
      serviceAuthenticationConfigured:!!env.MEDIDOCS_STORAGE_SECRET
    });
    if(url.pathname!=="/v1/object"&&! (url.pathname==="/v1/usage"&&request.method==="GET")) return json({success:false,error:"Not found."},404);
    const auth=request.headers.get("authorization")||"";
    if(!env.MEDIDOCS_STORAGE_SECRET||!equal(auth.startsWith("Bearer ")?auth.slice(7):"",env.MEDIDOCS_STORAGE_SECRET)) return json({success:false,error:"Unauthorized."},401);
    if(url.pathname==="/v1/usage") {
      try { return json({success:true,providers:await usage(env)}); }
      catch(e) { return json({success:false,error:"Storage usage ledger is unavailable."},503); }
    }
    if(!["GET","PUT"].includes(request.method)) return json({success:false,error:"Method not allowed."},405);
    const key=validKey(url.searchParams.get("key")); if(!key) return json({success:false,error:"A valid documents/ object key is required."},400);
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
      if(length>MAX_BYTES) return json({success:false,error:"Maximum upload size is 25 MiB."},413);
      const bytes=await request.arrayBuffer();
      if(!bytes.byteLength||bytes.byteLength>MAX_BYTES) return json({success:false,error:"Upload must be non-empty and no larger than 25 MiB."},413);
      const attempts=[];
      if(env.MEDIDOCS_R2) {
        const reservation=await reserveCapacity(env,"r2",bytes.byteLength);
        if(reservation) {
          try { return json({success:true,...await uploadToR2(request,env,key,bytes),usage:await usage(env)},201); }
          catch(e) { await releaseCapacity(env,"r2",bytes.byteLength); attempts.push("R2: "+(e?.message||"upload failed")); }
        } else attempts.push("R2 free allocation is full.");
      }
      if(env.B2_KEY_ID&&env.B2_APPLICATION_KEY&&env.B2_BUCKET_NAME&&env.B2_ENDPOINT) {
        const reservation=await reserveCapacity(env,"backblaze-b2",bytes.byteLength);
        if(reservation) {
          try { return json({success:true,...await uploadToB2(request,env,key,bytes),usage:await usage(env)},201); }
          catch(e) { await releaseCapacity(env,"backblaze-b2",bytes.byteLength); attempts.push("Backblaze: "+(e?.message||"upload failed")); }
        } else attempts.push("Backblaze free allocation is full.");
      }
      return json({success:false,error:"No free storage capacity is currently available.",details:attempts},507);
    }
  }
};