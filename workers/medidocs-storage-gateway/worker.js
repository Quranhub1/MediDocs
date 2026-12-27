const enc = new TextEncoder();
const MAX_BYTES = 25 * 1024 * 1024;
const json = (data, status=200) => new Response(JSON.stringify(data), {status, headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
const hex = b => [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("");
const hash = async v => hex(await crypto.subtle.digest("SHA-256", v));
const hmac = (k,v) => crypto.subtle.sign("HMAC", k, enc.encode(v));
const importHmac = raw => crypto.subtle.importKey("raw", raw, {name:"HMAC",hash:"SHA-256"}, false, ["sign"]);
const awsEncode = s => encodeURIComponent(s).replace(/[!'()*]/g,c=>"%"+c.charCodeAt(0).toString(16).toUpperCase());
const equal = (a,b) => { a=enc.encode(String(a||"")); b=enc.encode(String(b||"")); let d=a.length^b.length; for(let i=0;i<Math.max(a.length,b.length);i++) d|=(a[i]||0)^(b[i]||0); return d===0; };
const validKey = s => { const k=String(s||""); return k.startsWith("documents/") && k.length<=1024 && !k.includes("\\") && !/[\u0000-\u001f\u007f]/.test(k) && k.split("/").every(p=>p && p!=="." && p!=="..") ? k : ""; };

async function signAndFetch(request, env, key, bytes) {
  const endpoint=new URL(env.B2_ENDPOINT);
  const match=endpoint.hostname.match(/^s3\.([a-z0-9-]+)\.backblazeb2\.com$/i);
  if(!match) throw new Error("Invalid Backblaze S3 endpoint.");
  const region=match[1], method=request.method;
  const path="/"+awsEncode(env.B2_BUCKET_NAME)+"/"+key.split("/").map(awsEncode).join("/");
  const target=new URL(endpoint.origin+path);
  const now=new Date();
  const amz=now.toISOString().replace(/[:-]\.\d{3}/g,"").replace(/\.\d{3}/,"");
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

export default {
  async fetch(request,env) {
    const url=new URL(request.url);
    if(url.pathname==="/health"&&request.method==="GET") return json({
      service:"medidocs-storage-gateway",status:"ready",
      bucketConfigured:!!(env.B2_BUCKET_NAME&&env.B2_ENDPOINT),
      credentialsConfigured:!!(env.B2_KEY_ID&&env.B2_APPLICATION_KEY),
      serviceAuthenticationConfigured:!!env.MEDIDOCS_STORAGE_SECRET
    });
    if(url.pathname!=="/v1/object"||!["GET","PUT"].includes(request.method)) return json({success:false,error:"Not found."},404);
    const auth=request.headers.get("authorization")||"";
    if(!env.MEDIDOCS_STORAGE_SECRET||!equal(auth.startsWith("Bearer ")?auth.slice(7):"",env.MEDIDOCS_STORAGE_SECRET)) return json({success:false,error:"Unauthorized."},401);
    if(!env.B2_KEY_ID||!env.B2_APPLICATION_KEY||!env.B2_BUCKET_NAME||!env.B2_ENDPOINT) return json({success:false,error:"Backblaze configuration is incomplete."},503);
    const key=validKey(url.searchParams.get("key")); if(!key) return json({success:false,error:"A valid documents/ object key is required."},400);
    try {
      let bytes=new ArrayBuffer(0);
      if(request.method==="PUT") {
        const length=Number(request.headers.get("content-length")||0);
        if(length>MAX_BYTES) return json({success:false,error:"Maximum upload size is 25 MiB."},413);
        bytes=await request.arrayBuffer();
        if(!bytes.byteLength||bytes.byteLength>MAX_BYTES) return json({success:false,error:"Upload must be non-empty and no larger than 25 MiB."},413);
      }
      const upstream=await signAndFetch(request,env,key,bytes);
      if(!upstream.ok) return json({success:false,error:upstream.status===404?"Object not found in Backblaze.":"Backblaze S3 request failed with HTTP "+upstream.status+"."},upstream.status===404?404:502);
      if(request.method==="PUT") return json({success:true,key,size:bytes.byteLength,etag:upstream.headers.get("etag")||""},201);
      const headers=new Headers({"cache-control":"private, no-store","content-type":upstream.headers.get("content-type")||"application/octet-stream","x-storage-provider":"backblaze-b2"});
      for(const h of ["content-length","content-range","accept-ranges","etag","last-modified"]) { const v=upstream.headers.get(h); if(v) headers.set(h,v); }
      return new Response(upstream.body,{status:upstream.status,headers});
    } catch(e) { return json({success:false,error:e?.message||"Storage gateway request failed."},502); }
  }
};