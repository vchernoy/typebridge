/** Local-only #692 preview: actual Worker, synthetic auth and existing
 * editor source seams. No browser installation, remote data or deployment. */
import assert from 'node:assert/strict';
import { createCipheriv, createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile, readdir, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Buffer } from 'node:buffer';
import { URL, URLSearchParams } from 'node:url';
import process from 'node:process';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'vite';
import { rolldown } from 'rolldown';
import { inspectWireIngress } from '../e2e/fixtures/live-share-audit.ts';

const prefix=process.argv[2], args=process.argv.slice(3);
if(!prefix||args.some(a=>a!=='--check'&&!/^--(?:api-)?port=\d+$/.test(a)))throw new Error('Usage: node scripts/serve-live-share-local.mjs MINIFLARE_PREFIX [--check] [--port=4179] [--api-port=4180]');
const port=Number(args.find(a=>a.startsWith('--port='))?.slice(7)??4179);
if(!Number.isSafeInteger(port)||port<1024||port>65535)throw new Error('Choose a local unused port between 1024 and 65535');
const apiPort=Number(args.find(a=>a.startsWith('--api-port='))?.slice(11)??port+1);
if(!Number.isSafeInteger(apiPort)||apiPort<1024||apiPort>65535||apiPort===port)throw new Error('Choose a separate local unused API port');
const host='127.0.0.1',address=host+':'+port,origin='http://'+address,apiAddress=host+':'+apiPort,apiOrigin='http://'+apiAddress,root=await realpath(process.cwd());
const requireTool=createRequire(resolve(prefix,'package.json'));
const {Miniflare,Response}=requireTool('miniflare');
assert.equal(requireTool('miniflare/package.json').version,'4.20260730.0');
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const issuer='https://live-preview.invalid';
const jwks={keys:[{...publicKey.export({format:'jwk'}),kid:'local-preview',alg:'RS256'}]};
const token=()=>{
  const fields=[{alg:'RS256',kid:'local-preview'},{iss:issuer,sub:'local-preview-owner',azp:origin,sid:'sess_local_preview',exp:Math.floor(Date.now()/1000)+3600}].map(v=>Buffer.from(JSON.stringify(v)).toString('base64url'));
  return fields.join('.')+'.'+sign('RSA-SHA256',Buffer.from(fields.join('.')),privateKey).toString('base64url');
};
const marker=randomBytes(16).toString('hex');
const bundle=await rolldown({input:'live-preview-worker',platform:'neutral',plugins:[{
  name:'local-preview-worker-entry',resolveId(id){if(id==='live-preview-worker')return '\0live-preview-worker';},
  load(id){if(id==='\0live-preview-worker')return `export { default } from ${JSON.stringify(resolve(root,'server/src/worker.ts'))}`;},
}]});
const output=await bundle.generate({format:'esm'});await bundle.close();assert.equal(output.output.length,1);
const mf=new Miniflare({
  modules:true,script:output.output[0].code,compatibilityDate:'2026-08-06',
  d1Databases:{DB:'local-live-preview'},r2Buckets:{BLOBS:'local-live-preview'},
  bindings:{ALLOWED_ORIGIN:origin,AUTH_ISSUER:issuer,AUTH_ALLOWED_USERS:'local-preview-owner',LIVE_SHARE_ENABLED:'1',LIVE_SHARE_INCARNATION:marker},
  ratelimits:{
    LIVE_HEAD_LIMITER:{namespace_id:'6920',simple:{limit:240,period:60}},
    READ_LIMITER:{namespace_id:'6921',simple:{limit:120,period:60}},
    UPLOAD_LIMITER:{namespace_id:'6922',simple:{limit:10,period:60}},
    ACCOUNT_LIMITER:{namespace_id:'6923',simple:{limit:60,period:60}},
  },
  outboundService:async req=>{
    if(req.url===issuer+'/.well-known/jwks.json')return Response.json(jwks);
    throw new Error('Unexpected external network in isolated preview');
  },
});
let vite,apiServer,closing;
const wireAudit={accepted:0,violations:0};
const wireReasons=new Set();
const close=()=>closing??=(async()=>{await vite?.close();if(apiServer?.listening)await new Promise(resolve=>apiServer.close(resolve));await mf.dispose();})();
const injection={
  name:'local-only-live-share-preview',enforce:'pre',
  transformIndexHtml:{order:'pre',handler(html,ctx){
    if(ctx.path!=='/editor.html'&&ctx.path!=='/index.html'&&ctx.path!=='/')return html;
    // The real enabled build entry handles every Live Share path. Only the
    // synthetic Clerk-dialog adapter is inserted by this disposable harness.
    const module=/<script type="module" src="[^"]+"><\/script>/;
    assert(module.test(html),'Missing app entry script');
    return html.replace(module,'<script>window.__typebridgeTestClerk={email:"preview@example.invalid",code:"424242"};</script>$&');
  }},
  configureServer(server){
    server.middlewares.use((req,res,next)=>{
      if(req.headers.host!==address){res.statusCode=403;res.end('Local preview host only');return;}
      // Fixture containment: permit only this synthetic API and site.
      res.setHeader('Content-Security-Policy',"default-src 'self' blob: data:; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self' "+apiOrigin+"; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'");
      const path=new URL(req.url??'/',origin);
      if(path.origin!==origin){res.statusCode=403;res.end();return;}
      if(path.pathname==='/__live-preview/token'){
        if(req.method!=='POST'||req.headers.origin!==origin||path.search){res.statusCode=403;res.end();return;}
        res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json');res.end(JSON.stringify({token:token()}));return;
      }
      if(path.pathname==='/__live-preview/wire-audit'){
        if(req.method!=='GET'||path.search){res.statusCode=403;res.end();return;}
        res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json');res.end(JSON.stringify({...wireAudit,reasons:[...wireReasons]}));return;
      }
      if(path.pathname.startsWith('/api/v1/')){res.statusCode=404;res.end();return;}
      next();
    });
  },
};
async function serveApi(req,res){
  if(req.headers.host!==apiAddress){res.statusCode=403;res.end();return;}
  const path=new URL(req.url??'/',apiOrigin);
  if(path.origin!==apiOrigin||!path.pathname.startsWith('/api/v1/')){res.statusCode=404;res.end();return;}
  // Real HTTP boundary, independent of the browser's provisional headers.
  // Reject and latch every failure; no received values are ever recorded.
  const reasons=inspectWireIngress(req.headers.origin,req.headers.cookie!==undefined,origin);
  if(reasons.length){
    wireAudit.violations++;
    const method=['GET','PUT','POST','DELETE','OPTIONS'].includes(req.method)?req.method:'other';
    for(const reason of reasons)wireReasons.add('wire/'+method+': '+reason);
    res.statusCode=403;res.end('Local API ingress refused');return;
  }
  wireAudit.accepted++;
  try{
    const head=new globalThis.Headers();
    for(const [key,value] of Object.entries(req.headers))if(value!==undefined&&!['host','connection','content-length','accept-encoding','transfer-encoding'].includes(key))head.set(key,Array.isArray(value)?value.join(', '):value);
    const chunks=[];let size=0;
    for await(const bytes of req){size+=bytes.length;if(size>6*1024*1024){res.statusCode=413;res.end();return;}chunks.push(bytes);}
    // Deliberately a separate local origin, passed through actual Workerd;
    // neither the bridge nor the browser test synthesizes CORS responses.
    const response=await mf.dispatchFetch(apiOrigin+path.pathname+path.search,{method:req.method,headers:Object.fromEntries(head),...(size?{body:Buffer.concat(chunks)}:{})});
    res.statusCode=response.status;
    for(const [key,value] of response.headers)if(!['content-length','content-encoding','transfer-encoding','connection'].includes(key))res.setHeader(key,value);
    res.end(Buffer.from(await response.arrayBuffer()));
  }catch{res.statusCode=503;res.end('Local preview request unavailable');}
}
// Dev Vite prepends its own client module by default. Move that fixture-only
// script after the early verified scrub too; don't weaken the shipped ordering.
const preserveEarlyScrub={
  name:'local-preview-scrub-order',enforce:'post',
  transformIndexHtml:{order:'post',handler(html,ctx){
    if(ctx.path!=='/editor.html')return html;
    const client=/<script\s+type="module"\s+src="\/@vite\/client"><\/script>/;
    const found=html.match(client);
    if(found)html=html.replace(client,'').replace('</body>',found[0]+'</body>');
    assert(html.indexOf('root.dataset.liveBoot')<html.indexOf('type="module"'),'Local preview module precedes verified scrub');
    return html;
  }},
};

try{
  const db=await mf.getD1Database('DB');
  for(const file of (await readdir('server/migrations')).filter(x=>x.endsWith('.sql')).sort()){
    let sql=[];
    for(const line of (await readFile(resolve(root,'server/migrations',file),'utf8')).split('\n')){
      if(!line.trim()||/^\s*--/.test(line))continue;
      sql.push(line);
      if(line.trimEnd().endsWith(';')&&(!/^CREATE TRIGGER/i.test(sql[0])||/^END;\s*$/.test(line))){await db.prepare(sql.join('\n')).run();sql=[];}
    }
    assert.equal(sql.length,0);
  }
  await db.prepare('INSERT INTO live_share_incarnation(singleton,incarnation) VALUES(1,?)').bind(marker).run();
  apiServer=createHttpServer((req,res)=>void serveApi(req,res));
  await new Promise((resolve,reject)=>{apiServer.once('error',reject);apiServer.listen(apiPort,host,resolve);});
  process.env.VITE_LIVE_SHARE='1';
  vite=await createServer({root,envFile:false,envPrefix:'TYPEBRIDGE_LOCAL_PREVIEW_ONLY_',
    define:{
      'import.meta.env.VITE_ACCOUNT_API':JSON.stringify(apiOrigin+'/api/v1'),
      'import.meta.env.VITE_ACCOUNT_SIGN_IN':JSON.stringify('test:'+origin+'/__live-preview/token'),
      'import.meta.env.VITE_SHORT_LINK_API':JSON.stringify(apiOrigin+'/api/v1'),
      'import.meta.env.VITE_SHORT_LINK_PREVIEW_BASE':JSON.stringify(origin),
    },
    server:{host,port,strictPort:true,hmr:false,open:false},plugins:[injection,preserveEarlyScrub],logLevel:'error',
  });
  await vite.listen();
  if(args.includes('--check')){
    const get=async path=>{const response=await globalThis.fetch(origin+path);assert.equal(response.status,200,path);return response.text();};
    const html=await get('/editor.html?live=1');
    assert(html.includes('const localRecipientLaunch = (captured) =>'));
    assert(html.includes('window.__typebridgeTestClerk='));
    assert(html.indexOf('root.dataset.liveBoot')<html.indexOf('type="module"'));
    assert((await get('/src/editor-entry.ts')).includes('launchLiveOwnerWindow'));
    assert((await get('/src/main.ts')).includes('__typebridgeLiveShare'));
    assert((await get('/src/view/live-production-entry.ts')).includes('createExistingRecipientLauncher'));
    assert((await get('/src/account/client.ts')).includes(apiOrigin+'/api/v1'));
    assert((await get('/src/account/sign-in.ts')).includes('test:'+origin+'/__live-preview/token'));
    const signed=await globalThis.fetch(origin+'/__live-preview/token',{method:'POST',headers:{Origin:origin}});
    assert.equal(signed.status,200);const {token:jwt}=await signed.json();
    const me=await globalThis.fetch(apiOrigin+'/api/v1/me',{headers:{Origin:origin,Authorization:'Bearer '+jwt}});
    assert.equal(me.status,200);assert.equal((await me.json()).userId,'local-preview-owner');
    const absent=await globalThis.fetch(apiOrigin+'/api/v1/live/'+randomBytes(16).toString('hex'),{headers:{Origin:origin,Authorization:'Bearer '+jwt}});
    assert.equal(absent.status,404);assert.equal((await absent.json()).error,'not_found');
    const preflight=await globalThis.fetch(apiOrigin+'/api/v1/live/'+randomBytes(16).toString('hex'),{method:'OPTIONS',headers:{Origin:origin,'Access-Control-Request-Method':'PUT','Access-Control-Request-Headers':'authorization,content-type'}});
    assert.equal(preflight.status,204);assert.equal(preflight.headers.get('Access-Control-Allow-Origin'),origin);assert.equal(preflight.headers.get('Access-Control-Allow-Credentials'),null);
    const wrongOrigin=await globalThis.fetch(apiOrigin+'/api/v1/me',{headers:{Origin:'https://other.invalid',Authorization:'Bearer '+jwt}});
    assert.equal(wrongOrigin.status,403);assert.equal(wrongOrigin.headers.get('Access-Control-Allow-Origin'),null);
    const missingOrigin=await globalThis.fetch(apiOrigin+'/api/v1/me',{headers:{Authorization:'Bearer '+jwt}});
    assert.equal(missingOrigin.status,403);
    const cookieIngress=await globalThis.fetch(apiOrigin+'/api/v1/me',{headers:{Origin:origin,Cookie:'synthetic=not-allowed',Authorization:'Bearer '+jwt}});
    assert.equal(cookieIngress.status,403);
    const wire=JSON.parse(await get('/__live-preview/wire-audit'));
    assert.equal(wire.violations,3);assert.equal(wire.accepted,3);
    // Separately verify the actual Worker still rejects foreign Origin,
    // rather than mistaking the local bridge's rejection for Worker behavior.
    const workerWrong=await mf.dispatchFetch(apiOrigin+'/api/v1/me',{headers:{Origin:'https://other.invalid',Authorization:'Bearer '+jwt}});
    assert.equal(workerWrong.status,403);assert.equal(workerWrong.headers.get('Access-Control-Allow-Origin'),null);
    // Verify the separate local API can carry synthetic encrypted
    // request bodies all the way through actual D1/R2, not only GETs.
    const id=()=>randomBytes(16).toString('hex'), master=randomBytes(32), keyId=id(), doc=id(), original=id(), generation=id(), commitId=id();
    const seal=(key,bytes,aad)=>{
      const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(Buffer.from(aad));
      return {v:1,iv:iv.toString('base64url'),ct:Buffer.concat([cipher.update(bytes),cipher.final(),cipher.getAuthTag()]).toString('base64url')};
    };
    const request=async(path,method,auth,data,want=200)=>{
      const response=await globalThis.fetch(apiOrigin+'/api/v1'+path,{method,headers:{Origin:origin,Authorization:auth,'Content-Type':'application/json'},...(data===undefined?{}:{body:JSON.stringify(data)})});
      assert.equal(response.status,want,path);return response.json();
    };
    const owner='Bearer '+jwt, grant=randomBytes(32).toString('base64url'), liveKey=randomBytes(32), documentKey=randomBytes(32);
    await request('/account/keys/recovery-code?base=0','PUT',owner,{keyId,wrapped:{method:'recovery-code',...seal(randomBytes(32),master,'fixture-only')}});
    await request('/account/docs/'+original+'?base=0&key='+keyId,'PUT',owner,{
      wrappedKey:seal(master,documentKey,'dk:'+original),sealedTitle:seal(documentKey,Buffer.from(JSON.stringify('Synthetic preview')),'doc:'+original+':1:title'),
      content:seal(documentKey,Buffer.from(JSON.stringify({text:'Synthetic private preview',format:'plain'})),'doc:'+original+':1:content'),
    });
    const privateHead=await request('/account/docs/'+original,'GET',owner);
    const first={generation,revision:1,commitId,epoch:1};
    const content=seal(liveKey,Buffer.from(JSON.stringify({title:'Synthetic preview',text:'Synthetic shared preview',format:'plain'})),JSON.stringify(['live-share-v1',doc,generation,1,commitId,1]));
    await request('/live/'+doc,'POST',owner,{generation,nextCommitId:commitId,original:{id:original,revision:1,fingerprint:privateHead.fingerprint},keyId,role:'edit',expiresAt:Date.now()+60_000,
      tokenHash:createHash('sha256').update(grant).digest('hex'),wrappedKey:seal(master,liveKey,JSON.stringify(['live-share-key-v1',doc,generation,1,original])),content},201);
    const guest='Live '+grant;
    const remote=await request('/live/'+doc,'GET',guest);assert.equal(remote.commitId,commitId);assert.equal(remote.wrappedKey,undefined);
    const query=new URLSearchParams(Object.entries(first).map(([k,v])=>[k,String(v)]));
    assert.deepEqual((await request('/live/'+doc+'/content?'+query,'GET',guest)).content,content);
    await request('/live/'+doc+'/revoke','POST',owner,{generation,epoch:1,originalId:original});
    await request('/live/'+doc,'GET',guest,undefined,404);
    assert.equal((await globalThis.fetch(origin+'/__live-preview/token',{method:'POST',headers:{Origin:'https://other.invalid'}})).status,403);
    assert((await readFile('editor.html','utf8')).includes('const localRecipientLaunch = null;'));
    process.stdout.write('Local preview preflight passed: real application entry, synthetic sign-in, cross-origin actual Workerd and no shipped gate change. No browser executed.\n');
    await close();
  }else{
    process.stdout.write(`Local-only synthetic preview: ${origin}/editor.html (API ${apiOrigin})\nUse a fresh disposable browser profile; sign in as preview@example.invalid, code 424242. No real account/data. Ctrl-C stops and discards the in-memory backend.\n`);
    process.once('SIGINT',()=>void close().then(()=>{process.exitCode=0;}));
    process.once('SIGTERM',()=>void close().then(()=>{process.exitCode=0;}));
  }
}catch(error){await close();throw error;}
