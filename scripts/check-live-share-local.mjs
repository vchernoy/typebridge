/**
 * Opt-in #692 integration check: actual Worker entry running in Miniflare/workerd,
 * in-memory D1 and R2, and a synthetic JWKS issuer. Never runs deploy or uses remote bindings.
 * Install the separately pinned Miniflare in a scratch prefix and pass that prefix as argv[2].
 */
import assert from 'node:assert/strict';
import { randomBytes, createHash, generateKeyPairSync, sign, createCipheriv, createDecipheriv } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { readFile, readdir, mkdtemp, rm } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { URL, URLSearchParams } from 'node:url';
import { createRequire } from 'node:module';
import process from 'node:process';
import { rolldown } from 'rolldown';

const prefix = process.argv[2];
if (!prefix) throw new Error('Pass an isolated Miniflare installation prefix');
const requireTool = createRequire(resolve(prefix, 'package.json'));
const { Miniflare, Response } = requireTool('miniflare');
const { version } = requireTool('miniflare/package.json');
// workerd exports must be handlers/classes; the repo also exports constants for unit tests.
// The test entry re-exports only the unchanged default handler, exactly as a deployment entry.
const bundle = await rolldown({
  input: 'live-share-test-entry', platform: 'neutral',
  plugins: [{
    name: 'test-entry',
    resolveId(id) { if (id === 'live-share-test-entry') return '\0live-share-test-entry'; },
    load(id) { if (id === '\0live-share-test-entry') return `export { default } from ${JSON.stringify(resolve('server/src/worker.ts'))}`; },
  }],
});
const { output } = await bundle.generate({ format: 'esm' });
await bundle.close();
assert.equal(output.length, 1);
const worker = output[0].code;
// Bundle the actual recipient codec and transport, not a hand-written wire client.
const clientBundle = await rolldown({
  input: 'live-client-test-entry', platform: 'node',
  plugins: [{
    name: 'client-entry',
    resolveId(id) { if (id === 'live-client-test-entry') return '\0live-client-test-entry'; },
    load(id) {
      if (id === '\0live-client-test-entry') return `export { createRecipientLiveStore } from ${JSON.stringify(resolve('src/account/live-share-transport.ts'))}; export { liveShareHref, consumeLiveLink } from ${JSON.stringify(resolve('src/account/live-share-link.ts'))}; export { createOwnerLiveStore, continueOwnedLiveShare } from ${JSON.stringify(resolve('src/account/live-share-owner.ts'))}; export { AccountClient } from ${JSON.stringify(resolve('src/account/client.ts'))}; export { readOwnedLiveRevision } from ${JSON.stringify(resolve('src/account/live-share-document.ts'))};`;
    },
  }],
});
const { output: clientOutput } = await clientBundle.generate({ format: 'esm' });
await clientBundle.close();
assert.equal(clientOutput.length, 1);
// Vite normally supplies import.meta.env; this Node-only bundle uses the
// unconfigured empty environment and explicit AccountClient construction.
const { createRecipientLiveStore, liveShareHref, consumeLiveLink, createOwnerLiveStore, continueOwnedLiveShare, AccountClient, readOwnedLiveRevision } = await import('data:text/javascript;base64,' + Buffer.from('import.meta.env = {};\n' + clientOutput[0].code).toString('base64'));

const issuer = 'https://typebridge.test';
// Canonical production route names in this isolated Workerd dispatcher only.
// All HTTP is mf.dispatchFetch; no production connection or real data.
const origin = 'https://typebridge.net';
const api = 'https://api.typebridge.net/api/v1';
const keyId = randomBytes(16).toString('hex');
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'synthetic', alg: 'RS256' }] };
const jwt = (sub) => {
  const segments = [ { alg: 'RS256', kid: 'synthetic' }, { iss: issuer, sub, azp: origin, sid: 'sess_synthetic', exp: Math.floor(Date.now()/1000) + 600 } ].map(v => Buffer.from(JSON.stringify(v)).toString('base64url')).join('.');
  return 'Bearer ' + segments + '.' + sign('RSA-SHA256', Buffer.from(segments), privateKey).toString('base64url');
};
const owner = jwt('owner'), other = jwt('other');
let checks = 0;
const eq = (a,b) => { assert.deepEqual(a,b); checks++; };
const id = () => randomBytes(16).toString('hex');
const link = () => ({ token: randomBytes(32).toString('base64url'), key: randomBytes(32) });
const master = randomBytes(32);
function seal(key, plain, aad) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  return { v: 1, iv: iv.toString('base64url'), ct: Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]).toString('base64url') };
}
function open(key, box, aad) {
  const data = Buffer.from(box.ct, 'base64url'), d = createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64url'));
  d.setAAD(Buffer.from(aad)); d.setAuthTag(data.subarray(-16));
  return Buffer.concat([d.update(data.subarray(0,-16)), d.final()]);
}
const aad = (doc, h) => JSON.stringify(['live-share-v1', doc, h.generation, h.revision, h.commitId, h.epoch]);
const wrappedAAD = (doc, gen, epoch, originalId) => JSON.stringify(['live-share-key-v1', doc, gen, epoch, originalId]);
const head = ({generation, revision, commitId, epoch}) => ({generation, revision, commitId, epoch});
const revokeScope = ({generation,epoch},originalId) => ({generation,epoch,originalId});
const grant = (doc, gen, epoch, originalId, l, role, expiry = Date.now()+120000) => ({
  keyId, tokenHash: createHash('sha256').update(l.token).digest('hex'), role, expiresAt: expiry,
  wrappedKey: seal(master, l.key, wrappedAAD(doc, gen, epoch, originalId)),
});
const payload = (doc, h, l, text) => ({ nextCommitId: h.commitId, content: seal(l.key, Buffer.from(text), aad(doc,h)) });
const params = h => new URLSearchParams(Object.entries(head(h)).map(([k,v])=>[k,String(v)])).toString();
let mf, restoreScratch;
const incarnation='a'.repeat(32), rotatedIncarnation='b'.repeat(32);
function setup(enabled, rateBudget=false, cleanup=false, marker=incarnation, persistence={}) {
  return new Miniflare({
    modules: true, script: worker, compatibilityDate: '2026-08-06',
    ...persistence,
    d1Databases: { DB: 'local-live-share' }, r2Buckets: { BLOBS: 'local-live-share' },
    bindings: { ALLOWED_ORIGIN: origin, AUTH_ISSUER: issuer, AUTH_ALLOWED_USERS: 'owner,other',
      ...(enabled ? { LIVE_SHARE_ENABLED: '1', LIVE_SHARE_INCARNATION: marker } : {}), ...(cleanup ? { LIVE_SHARE_CLEANUP_ENABLED:'1', LIVE_SHARE_INCARNATION:marker } : {}) },
    ...(cleanup?{unsafeTriggerHandlers:true}:{}),
    ...(rateBudget?{ratelimits:{
      LIVE_HEAD_LIMITER:{namespace_id:'6920',simple:{limit:240,period:60}},
      READ_LIMITER:{namespace_id:'6921',simple:{limit:120,period:60}},
      UPLOAD_LIMITER:{namespace_id:'6922',simple:{limit:10,period:60}},
      ACCOUNT_LIMITER:{namespace_id:'6923',simple:{limit:60,period:60}},
    }}:{}),
    outboundService: async req => {
      if (req.url === issuer + '/.well-known/jwks.json') return Response.json(jwks);
      throw new Error('Unexpected network in offline test');
    },
  });
}
async function dispatch(path, method='GET', auth, data, want=200, originOverride=origin) {
  const result = await mf.dispatchFetch(api+path, { method, headers: { Origin: originOverride, ...(auth ? {Authorization:auth} : {}), 'Content-Type':'application/json' }, ...(data !== undefined ? {body: JSON.stringify(data)} : {}) });
  const content = await result.json();
  assert.equal(result.status,want,JSON.stringify(content));
  checks++;
  return content;
}
async function migrate(db){
  // Split real migrations at top-level statement boundaries, preserving trigger bodies.
  for (const file of (await readdir('server/migrations')).filter(x=>x.endsWith('.sql')).sort()) {
    let sql = [];
    for (const line of (await readFile('server/migrations/'+file,'utf8')).split('\n')) {
      if (!line.trim() || /^\s*--/.test(line)) continue;
      sql.push(line);
      if (line.trimEnd().endsWith(';') && (!/^CREATE TRIGGER/i.test(sql[0]) || /^END;\s*$/.test(line))) {
        await db.prepare(sql.join('\n')).run(); sql=[];
      }
    }
    eq(sql,[]);
  }
  // Explicit local fixture provisioning, not runtime migration/repair.
  await db.prepare('INSERT INTO live_share_incarnation(singleton,incarnation) VALUES(1,?)').bind(incarnation).run();
}
try {
  mf = setup(false);
  await dispatch('/live/'+id(),'GET',owner,undefined,404); // even without schema or data
  await mf.dispose();
  mf = setup(true);
  const db = await mf.getD1Database('DB');
  const r2 = await mf.getR2Bucket('BLOBS');
  await migrate(db);
  const wrappedMaster = seal(randomBytes(32), master, 'setup');
  await dispatch('/account/keys/recovery-code?base=0','PUT',owner,{keyId,wrapped:{method:'recovery-code',...wrappedMaster}});
  const originalId=id();
  const privatePayload=(revision,title,text)=>{
    const privateKey=randomBytes(32);
    return {wrappedKey:seal(master,privateKey,'dk:'+originalId),
      sealedTitle:seal(privateKey,Buffer.from(JSON.stringify(title)),'doc:'+originalId+':'+revision+':title'),
      content:seal(privateKey,Buffer.from(JSON.stringify({text,format:'markdown'})),'doc:'+originalId+':'+revision+':content')};
  };
  await dispatch('/account/docs/'+originalId+'?base=0&key='+keyId+'&keepDeleted=1','PUT',owner,privatePayload(1,'private original','before'));
  const originalHead=await dispatch('/account/docs/'+originalId,'GET',owner);
  const original={id:originalId,revision:1,fingerprint:originalHead.fingerprint};
  const doc=id(), l=link(), path='/live/'+doc, h1={generation:id(),revision:1,commitId:id(),epoch:1};
  const g=grant(doc,h1.generation,1,originalId,l,'edit');
  const initial='synthetic document\n\n:slider[Test]{input=quantity}';
  await dispatch(path,'POST',owner,{generation:h1.generation,original,...g,...payload(doc,h1,l,initial)},201);
  await dispatch(path,'GET',other,undefined,404);
  await dispatch(path,'GET','Live '+link().token,undefined,404);
  await dispatch(path,'GET',undefined,undefined,401);
  const guest='Live '+l.token;
  const h=await dispatch(path,'GET',guest);
  eq(head(h),h1);
  eq(Object.hasOwn(h,'wrappedKey'),false);
  eq(Object.hasOwn(h,'originalId'),false);
  eq(Object.hasOwn(h,'content'),false);
  eq(Object.hasOwn(h,'owner_id'),false);
  await dispatch(path,'GET',guest,undefined,403,'https://unexpected.test');
  const row=await db.prepare('SELECT * FROM live_share_docs WHERE id = ?').bind(doc).first();
  eq(row.token_hash,g.tokenHash);eq(row.owner_id,'owner');
  eq(JSON.stringify(row).includes(initial),false);
  eq(JSON.stringify(row).includes(l.token),false);
  eq(JSON.stringify(row).includes(l.key.toString('base64url')),false);
  const stored=await r2.get(row.object_key);
  const sealed=JSON.parse(await stored.text());
  eq(open(l.key,sealed,aad(doc,h1)).toString(),initial);
  const content=await dispatch(path+'/content?'+params(h1),'GET',guest);
  eq(open(l.key,content.content,aad(doc,h1)).toString(),initial);
  const h2a={...h1,revision:2,commitId:id()}, h2b={...h1,revision:2,commitId:id()};
  const requests=[h2a,h2b].map(async (next,i)=>{
    const r=await mf.dispatchFetch(api+path,{method:'PUT',headers:{Origin:origin,Authorization:guest,'Content-Type':'application/json'},body:JSON.stringify({...h1,...payload(doc,next,l,'new '+i)})});
    return {status:r.status,body:await r.json()};
  });
  const results=await Promise.all(requests);
  eq(results.map(x=>x.status).sort(),[200,409]);
  const winner=head(results.find(x=>x.status===200).body);
  const winnerIndex=winner.commitId===h2a.commitId?0:1;
  const read=await dispatch(path+'/content?'+params(winner),'GET',guest);
  eq(open(l.key,read.content,aad(doc,winner)).toString(),'new '+winnerIndex);
  await dispatch(path,'PUT',guest,{...winner,...payload(doc,{...winner,revision:3,commitId:h1.commitId},l,'reuse')},409);
  const closed=await dispatch(path+'/revoke','POST',owner,revokeScope(h1,originalId));
  eq(head(closed),winner);
  await dispatch(path,'GET',guest,undefined,404);
  await dispatch(path+'/content?'+params(winner),'GET',guest,undefined,404);
  const old=await dispatch(path+'/content?'+params(winner),'GET',owner);
  eq(open(l.key,old.content,aad(doc,winner)).toString(),'new '+winnerIndex);
  const fresh=link(), h3={...winner,revision:3,epoch:2,commitId:id()};
  await dispatch(path+'/reissue','POST',owner,{...winner,...grant(doc,h1.generation,2,originalId,fresh,'view'),...payload(doc,h3,fresh,'retained view')});
  await dispatch(path,'GET',guest,undefined,404);
  const newGuest='Live '+fresh.token;
  await dispatch(path+'/revoke','POST',owner,revokeScope(h1,originalId),409);
  await dispatch(path+'/revoke','POST',other,revokeScope(h3,originalId),404);
  await dispatch(path+'/revoke','POST',owner,revokeScope(h3,id()),409);
  const got=await dispatch(path+'/content?'+params(h3),'GET',newGuest);
  eq(open(fresh.key,got.content,aad(doc,h3)).toString(),'retained view');
  const inspected=await dispatch(path+'/content?'+params(h3),'GET',owner);
  eq(inspected.head.originalId,originalId);
  eq(open(master,inspected.head.wrappedKey,wrappedAAD(doc,h3.generation,h3.epoch,originalId)).toString('hex'),fresh.key.toString('hex'));
  await dispatch(path+'/history','GET',guest,undefined,404);
  await dispatch(path+'/history','GET',newGuest,undefined,404);
  await dispatch(path+'/history','GET',other,undefined,404);
  const history=await dispatch(path+'/history','GET',owner);
  eq(history.versions.map(v=>[v.revision,v.epoch]),[[2,1],[1,1]]);
  eq(Object.hasOwn(history.versions[0],'wrappedKey'),false);
  const first=await dispatch(path+'/history?'+params(h1),'GET',owner);
  const oldEpochKey=open(master,first.head.wrappedKey,wrappedAAD(doc,h1.generation,1,originalId));
  eq(oldEpochKey.toString('hex'),l.key.toString('hex'));
  eq(open(oldEpochKey,first.content,aad(doc,h1)).toString(),initial);
  await dispatch(path+'/history?'+params(h1),'GET',newGuest,undefined,404);
  await dispatch(path+'/history?'+params(h3),'GET',owner,undefined,404);
  const guard={id:doc,...head(h3),grantPresent:true,fingerprint:original.fingerprint};
  const privatePath='/account/docs/'+originalId+'?base=1&key='+keyId+'&keepDeleted=1';
  const privateSaved={...privatePayload(2,'reviewed','retained view'),liveSaveBack:guard};
  await dispatch(privatePath,'PUT',newGuest,privateSaved,401);
  await dispatch(privatePath,'PUT',owner,{...privateSaved,liveSaveBack:{...guard,epoch:1}},409);
  await dispatch(privatePath,'PUT',owner,privateSaved);
  const savedOriginal=await dispatch('/account/docs/'+originalId,'GET',owner);
  eq(savedOriginal.revision,2);
  const savedKey=open(master,savedOriginal.wrappedKey,'dk:'+originalId);
  eq(JSON.parse(open(savedKey,savedOriginal.content,'doc:'+originalId+':2:content').toString()),{text:'retained view',format:'markdown'});
  await dispatch(privatePath,'PUT',owner,privateSaved,409);
  assert.throws(()=>open(l.key,got.content,aad(doc,h3)));checks++;
  await dispatch(path,'PUT',newGuest,{...h3,...payload(doc,{...h3,revision:4,commitId:id()},fresh,'blocked')},403);
  eq((await db.prepare('SELECT COUNT(*) AS count FROM live_share_commits').first()).count,3);
  eq((await db.prepare('SELECT COUNT(*) AS count FROM live_share_tokens').first()).count,2);
  eq((await db.prepare('SELECT COUNT(*) AS count FROM live_share_orphans').first()).count,0);
  eq((await db.prepare('SELECT COUNT(*) AS count FROM account_docs').first()).count,1);
  eq((await r2.list({prefix:'live/'})).objects.length,3);
  eq((await db.prepare('SELECT COUNT(*) AS count FROM live_share_versions').first()).count,2);

  // Real recipient client against this same actual Workerd/D1/R2 instance.
  const clientDoc=id(), clientGrant=link(), clientHead={id:clientDoc,generation:id(),revision:1,commitId:id(),epoch:1};
  const clientInitial={title:'Synthetic shared client',text:'original client data',format:'markdown'};
  const privateCurrent={id:originalId,revision:savedOriginal.revision,fingerprint:savedOriginal.fingerprint};
  await dispatch('/live/'+clientDoc,'POST',owner,{generation:clientHead.generation,original:privateCurrent,
    ...grant(clientDoc,clientHead.generation,1,originalId,clientGrant,'edit'),
    ...payload(clientDoc,clientHead,clientGrant,JSON.stringify(clientInitial))},201);
  const clientKey=await globalThis.crypto.subtle.importKey('raw',clientGrant.key,{name:'AES-GCM',length:256},true,['encrypt','decrypt']);
  const href=await liveShareHref('/editor.html',clientHead,clientGrant.token,clientKey);
  eq(consumeLiveLink(new URL(href,origin),{replaceState(){}}).kind,'scrub_failed');
  const pollingCounts={head:0,content:0};
  const countPoll=request=>{if(request.method==='GET'){const path=new URL(request.url).pathname;if(path.endsWith('/content'))pollingCounts.content++;else if(path.endsWith('/'+clientDoc))pollingCounts.head++;}};
  const openClient=async()=>{
    let scrubbed=false;
    const location=new URL(href,origin);
    const route=consumeLiveLink(location,{replaceState(state,title,url){eq(url,'/editor.html?live=1');location.href=new URL(url,location.href).href;scrubbed=true;}});
    eq(route.kind,'live');
    return createRecipientLiveStore(origin,route.capability,async(input,init)=>{
      eq(scrubbed,true);
      eq(location.hash,'');
      const request=new globalThis.Request(input,init);
      eq(new URL(request.url).origin,new URL(api).origin);
      eq(request.mode,'cors');
      eq(request.headers.get('Authorization'),'Live '+clientGrant.token);
      eq(request.referrerPolicy,'no-referrer');
      eq(request.redirect,'error');
      eq(request.credentials,'omit');
      countPoll(request);
      return mf.dispatchFetch(request.url,{...init,headers:{...Object.fromEntries(request.headers),Origin:origin}});
    }, api);
  };
  const clientA=await openClient(),clientB=await openClient();
  const clientSignal=()=>new globalThis.AbortController().signal;
  eq((await clientA.read(clientSignal())).snapshot.content,clientInitial);
  eq((await clientB.read(clientSignal())).snapshot.content,clientInitial);
  const clientEdited={...clientInitial,text:'client persisted via actual transport'};
  const clientSaved=await clientA.commit(clientHead,clientEdited,clientSignal());
  eq(clientSaved.kind,'saved');
  eq((await clientB.commit(clientHead,{...clientInitial,text:'stale'},clientSignal())).kind,'conflict');
  eq((await clientB.read(clientSignal())).snapshot.content,clientEdited);
  // Selected owner transport uses the independently unlocked account, never
  // the guest capability. Wrong original/revision and View commits fail.
  const masterKey=await globalThis.crypto.subtle.importKey('raw',master,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const unlocked={masterKey,keyId};
  const accountClient=new AccountClient(api,async()=>owner.slice(7),async(input,init)=>{
    const request=new globalThis.Request(input,init);
    countPoll(request);
    return mf.dispatchFetch(request.url,{...init,headers:{...Object.fromEntries(request.headers),Origin:origin}});
  });
  const account={client:accountClient,unlocked,use:()=>unlocked,onChange:()=>()=>{}};
  const selected={identity:clientSaved.identity,originalId,keyId,mode:'view'};
  const boundView=createOwnerLiveStore(account,selected.identity,selected);
  eq((await boundView.read(clientSignal())).snapshot.content,clientEdited);
  eq((await boundView.commit(selected.identity,clientEdited,clientSignal())).kind,'denied');
  const wrong={...selected,originalId:id()};
  eq((await createOwnerLiveStore(account,wrong.identity,wrong).read(clientSignal())).kind,'denied');
  const divergent={...selected,identity:{...selected.identity,commitId:id()}};
  eq((await createOwnerLiveStore(account,divergent.identity,divergent).read(clientSignal())).kind,'denied');
  const edit={...selected,mode:'edit'}, boundEdit=createOwnerLiveStore(account,edit.identity,edit);
  eq((await boundEdit.read(clientSignal())).snapshot.content,clientEdited);
  const ownerEdited={...clientEdited,text:'owner authenticated edit'};
  const ownerSaved=await boundEdit.commit(edit.identity,ownerEdited,clientSignal());
  eq(ownerSaved.kind,'saved');
  eq((await clientB.read(clientSignal())).snapshot.content,ownerEdited);
  eq((await dispatch('/account/docs/'+originalId,'GET',owner)).revision,savedOriginal.revision);
  const clientC=await openClient(),clientD=await openClient(),clientE=await openClient(),clientF=await openClient();
  const pollStores=[clientA,clientB,clientC,clientD,clientE,clientF,boundView,boundEdit];
  for(const store of pollStores)eq((await store.read(clientSignal())).snapshot.content,ownerEdited);
  pollingCounts.head=0;pollingCounts.content=0;
  for(let tick=0;tick<30;tick++){
    const synced=await Promise.all(pollStores.map(store=>store.read(clientSignal())));
    eq(synced.every(answer=>answer.kind==='snapshot'&&answer.snapshot.content.text===ownerEdited.text),true);
  }
  eq(pollingCounts,{head:240,content:0});
  clientC.dispose();clientD.dispose();clientE.dispose();clientF.dispose();
  // Actual local Workerd race: one continuing guest write vs an owner
  // revocation scoped to the first epoch (several content commits old).
  const racing={...ownerSaved.identity,revision:ownerSaved.identity.revision+1,commitId:id()};
  const racingContent={...ownerEdited,text:'last concurrent guest edit'};
  const closing=dispatch('/live/'+clientDoc+'/revoke','POST',owner,revokeScope(clientHead,originalId));
  const racingSave=mf.dispatchFetch(api+'/live/'+clientDoc,{method:'PUT',headers:{Origin:origin,Authorization:'Live '+clientGrant.token,'Content-Type':'application/json'},
    body:JSON.stringify({...head(ownerSaved.identity),...payload(clientDoc,racing,clientGrant,JSON.stringify(racingContent))})});
  const [closedClient,racingReply]=await Promise.all([closing,racingSave]);
  eq([200,404].includes(racingReply.status),true);
  const expectedFinal=racingReply.status===200?racing:ownerSaved.identity;
  eq(head(closedClient),head(expectedFinal));
  const preserved=await dispatch('/live/'+clientDoc+'/content?'+params(expectedFinal),'GET',owner);
  eq(JSON.parse(open(clientGrant.key,preserved.content,aad(clientDoc,expectedFinal)).toString()),racingReply.status===200?racingContent:ownerEdited);
  eq((await boundView.read(clientSignal())).kind,'denied');
  boundView.dispose(); boundEdit.dispose();
  eq((await clientA.read(clientSignal())).kind,'denied');
  eq((await clientB.read(clientSignal())).kind,'denied');
  // Actual owner-only discovery and deterministic pagination. The existing
  // normal create cap is 16; inject metadata only to model restored over-cap
  // rows without issuing real guest grants or touching external data.
  const discover='/live/by-original/'+originalId;
  const beforeDiscovery=await dispatch(discover,'GET',owner);
  eq(beforeDiscovery.copies.map(c=>c.id).sort(),[doc,clientDoc].sort());
  eq(beforeDiscovery.next,null);
  for (const c of beforeDiscovery.copies) {
    eq(Object.keys(c).sort(),['id','originalId','generation','revision','commitId','epoch','role','expiresAt','updatedAt','grantPresent','continuedFrom','continuedTo'].sort());
    eq(c.originalId,originalId); eq(c.role,c.id===doc?'view':null); eq(c.grantPresent,c.id===doc);
  }
  await dispatch(discover,'GET',newGuest,undefined,404);
  await dispatch(discover,'GET',undefined,undefined,401);
  eq((await dispatch(discover,'GET',other)).copies,[]);
  await dispatch(discover+'?after=bad','GET',owner,undefined,400);
  await dispatch(discover+'?after='+doc+'&after='+clientDoc,'GET',owner,undefined,400);
  // Actual encrypted cap recovery: originally authorized source stays
  // closed with exact accepted content/history; new identity and key are fresh.
  const capDoc=id(), capGrant=link(), capFirst={id:capDoc,generation:id(),revision:1,commitId:id(),epoch:1};
  await dispatch('/live/'+capDoc,'POST',owner,{generation:capFirst.generation,original:privateCurrent,
    ...grant(capDoc,capFirst.generation,1,originalId,capGrant,'edit'),
    ...payload(capDoc,capFirst,capGrant,JSON.stringify(clientInitial))},201);
  const capRow=await db.prepare('SELECT * FROM live_share_docs WHERE id = ?').bind(capDoc).first();
  const near={...capFirst,revision:4095}, nearBytes=JSON.stringify(payload(capDoc,near,capGrant,JSON.stringify(clientInitial)).content);
  await r2.put(capRow.object_key,nearBytes);
  await db.prepare('UPDATE live_share_docs SET revision = ?, size = ? WHERE id = ?').bind(4095,Buffer.byteLength(nearBytes),capDoc).run();
  const cap={...near,revision:4096,commitId:id()}, capContent={...clientInitial,text:'last accepted at the cap'};
  const capGuest='Live '+capGrant.token;
  await dispatch('/live/'+capDoc,'PUT',capGuest,{...head(near),...payload(capDoc,cap,capGrant,JSON.stringify(capContent))});
  eq((await dispatch('/live/'+capDoc,'PUT',capGuest,{...head(cap),...payload(capDoc,{...cap,revision:4097,commitId:id()},capGrant,'blocked')},409)).error,'revision_limit');
  await dispatch('/live/'+capDoc+'/revoke','POST',owner,revokeScope(capFirst,originalId));
  const reviewedCap=await readOwnedLiveRevision(account,cap);
  eq(reviewedCap.content,capContent); eq(reviewedCap.grantPresent,false);
  const continued=await continueOwnedLiveShare(account,reviewedCap,'/editor.html','view',Date.now()+120000);
  eq(continued.kind,'shared'); eq(continued.identity.revision,1); eq(continued.identity.epoch,1);
  const continuationPath='/live/'+continued.identity.id;
  const continuedHead=await dispatch(continuationPath,'GET',owner);
  eq(continuedHead.originalId,originalId);eq(continuedHead.continuedFrom,capDoc);
  const continuedContent=await dispatch(continuationPath+'/content?'+params(continued.identity),'GET',owner);
  assert.throws(()=>open(capGrant.key,continuedContent.content,aad(continued.identity.id,continued.identity)));checks++;
  const continuedKey=Buffer.from(new URL(continued.href,origin).hash.split('.').at(-1),'base64url');
  eq(JSON.parse(open(continuedKey,continuedContent.content,aad(continued.identity.id,continued.identity)).toString()),capContent);
  eq((await dispatch('/live/'+capDoc+'/history','GET',owner)).versions.map(v=>v.revision),[4095]);
  eq(await readOwnedLiveRevision(account,cap),reviewedCap);
  await dispatch('/live/'+capDoc,'GET',capGuest,undefined,404);
  eq((await dispatch('/account/docs/'+originalId,'GET',owner)).revision,savedOriginal.revision);
  eq((await continueOwnedLiveShare(account,reviewedCap,'/editor.html','view',Date.now()+120000)).kind,'conflict');
  const capList=await dispatch(discover,'GET',owner);
  eq(capList.copies.find(c=>c.id===capDoc).continuedTo,continued.identity.id);
  eq(capList.copies.find(c=>c.id===continued.identity.id).continuedFrom,capDoc);
  const source=await db.prepare('SELECT * FROM live_share_docs WHERE id = ?').bind(clientDoc).first();
  async function restored(ownerId, original) {
    const restoredId=id(), values={...source,id:restoredId,owner_id:ownerId,original_id:original,commit_id:id(),
      token_hash:id()+id(),role:'view',expires_at:Date.now()+120000,object_key:'synthetic-restored/'+restoredId};
    const fields=Object.keys(values);
    await db.prepare(`INSERT INTO live_share_docs (${fields.join(',')}) VALUES (${fields.map(()=>'?').join(',')})`).bind(...fields.map(k=>values[k])).run();
    return restoredId;
  }
  const expected=[doc,clientDoc,capDoc,continued.identity.id];
  for(let i=0;i<17;i++) expected.push(await restored('owner',originalId));
  expected.sort();
  const unrelatedOriginal=id(), unrelated=await restored('owner',unrelatedOriginal), foreign=await restored('other',originalId);
  const one=await dispatch(discover,'GET',owner);
  eq(one.copies.map(c=>c.id),expected.slice(0,16)); eq(one.next,expected[15]);
  const two=await dispatch(discover+'?after='+one.next,'GET',owner);
  eq(two.copies.map(c=>c.id),expected.slice(16)); eq(two.next,null);
  eq((await dispatch('/live/by-original/'+unrelatedOriginal,'GET',owner)).copies.map(c=>c.id),[unrelated]);
  eq((await dispatch(discover,'GET',other)).copies.map(c=>c.id),[foreign]);
  // Fresh local instance with actual Miniflare ratelimit bindings; do not
  // let the other synthetic integrity scenarios consume this minute budget.
  await mf.dispose();
  mf=setup(true,true);
  await migrate(await mf.getD1Database('DB'));
  await dispatch('/account/keys/recovery-code?base=0','PUT',owner,{keyId,wrapped:{method:'recovery-code',...wrappedMaster}});
  await dispatch('/account/docs/'+originalId+'?base=0&key='+keyId,'PUT',owner,privatePayload(1,'private original','before'));
  const rateOriginal=await dispatch('/account/docs/'+originalId,'GET',owner);
  const rateDoc=id(),rateKey=link(),rateHead={id:rateDoc,generation:id(),revision:1,commitId:id(),epoch:1},ratePath='/live/'+rateDoc;
  await dispatch(ratePath,'POST',owner,{generation:rateHead.generation,
    original:{id:originalId,revision:1,fingerprint:rateOriginal.fingerprint},
    ...grant(rateDoc,rateHead.generation,1,originalId,rateKey,'edit'),
    ...payload(rateDoc,rateHead,rateKey,JSON.stringify(clientInitial))},201);
  const rateGuest='Live '+rateKey.token;
  // Miniflare counts by the minute of the clock: with little of it left, the counts would start again halfway.
  const leftOfMinute=60_000-Date.now()%60_000;
  if(leftOfMinute<30_000)await setTimeout(leftOfMinute);
  for(let tick=0;tick<30;tick++){
    await Promise.all(Array.from({length:6},()=>dispatch(ratePath,'GET',rateGuest)));
  }
  // Eight guest windows would exactly consume 240 head requests, and
  // ciphertext is a separately limited lane. All tests are local only.
  for(let tick=0;tick<10;tick++)await Promise.all(Array.from({length:6},()=>dispatch(ratePath,'GET',rateGuest)));
  eq((await dispatch(ratePath,'GET',rateGuest,undefined,429)).error,'rate_limited');
  await Promise.all(Array.from({length:6},()=>dispatch(ratePath+'/content?'+params(rateHead),'GET',rateGuest)));
  for(let i=0;i<10;i++)await dispatch(ratePath,'PUT',rateGuest,{},400);
  const limitedGuest=await mf.dispatchFetch(api+ratePath,{method:'PUT',headers:{Origin:origin,Authorization:rateGuest,'Content-Type':'application/json'},body:'{}'});
  eq(limitedGuest.status,429);eq(limitedGuest.headers.get('Retry-After'),'60');eq((await limitedGuest.json()).error,'rate_limited');
  for(let tick=0;tick<30;tick++)await Promise.all(Array.from({length:4},()=>dispatch(ratePath+'?poll=1','GET',owner)));
  eq((await dispatch(ratePath+'?poll=1','GET',owner,undefined,429)).error,'rate_limited');
  for(let i=0;i<10;i++)await dispatch(ratePath,'PUT',owner,{},400);
  eq((await dispatch(ratePath,'PUT',owner,{},429)).error,'rate_limited');
  await dispatch(ratePath,'GET',owner);
  await dispatch(ratePath+'/revoke','POST',owner,revokeScope(rateHead,originalId));
  eq((await dispatch(ratePath+'/content?'+params(rateHead),'GET',rateGuest,undefined,404)).error,'not_found');
  // Isolated actual scheduled Worker invocation. The local-only option
  // exposes Miniflare's built-in handler trigger; no deployed schedule.
  await mf.dispose();mf=setup(true,false,true);
  const cleanupDb=await mf.getD1Database('DB'),cleanupR2=await mf.getR2Bucket('BLOBS');
  await migrate(cleanupDb);
  await dispatch('/account/keys/recovery-code?base=0','PUT',owner,{keyId,wrapped:{method:'recovery-code',...wrappedMaster}});
  await dispatch('/account/docs/'+originalId+'?base=0&key='+keyId,'PUT',owner,privatePayload(1,'private original','before'));
  const cleanOriginal=await dispatch('/account/docs/'+originalId,'GET',owner);
  const cleanDoc=id(),cleanKey=link(),cleanHead={id:cleanDoc,generation:id(),revision:1,commitId:id(),epoch:1},cleanPath='/live/'+cleanDoc;
  await dispatch(cleanPath,'POST',owner,{generation:cleanHead.generation,
    original:{id:originalId,revision:1,fingerprint:cleanOriginal.fingerprint},
    ...grant(cleanDoc,cleanHead.generation,1,originalId,cleanKey,'edit'),
    ...payload(cleanDoc,cleanHead,cleanKey,JSON.stringify(clientInitial))},201);
  const cleanNext={...cleanHead,revision:2,commitId:id()};
  await dispatch(cleanPath,'PUT','Live '+cleanKey.token,{...head(cleanHead),...payload(cleanDoc,cleanNext,cleanKey,JSON.stringify(clientEdited))});
  await dispatch(cleanPath+'/revoke','POST',owner,revokeScope(cleanHead,originalId));
  const cleanOld=Date.now()-3_600_001,wall=Date.now(),claim=cleanupDb.prepare(`INSERT INTO live_share_orphans(object_key,incarnation,owner_id,state,since) VALUES (?,'${incarnation}',?,?,?)`);
  const keys=Array.from({length:405},()=> 'live/'+id()+'/'+id());
  for(let i=0;i<keys.length;i++){await claim.bind(keys[i],'synthetic-owner-'+Math.floor(i/50),'discard',0).run();await cleanupR2.put(keys[i],'synthetic orphan');}
  const unknownKey='live/'+id()+'/'+id(),freshKey='live/'+id()+'/'+id();
  await claim.bind(unknownKey,'owner','pending',cleanOld).run();await cleanupR2.put(unknownKey,'old uncertain object');
  await claim.bind(freshKey,'owner','pending',wall).run();await cleanupR2.put(freshKey,'fresh object');
  const retained=(await cleanupDb.prepare('SELECT object_key FROM live_share_docs UNION SELECT object_key FROM live_share_versions UNION SELECT object_key FROM account_docs').all()).results.map(row=>row.object_key);
  for(const key of retained)await claim.bind(key,'wrong-owner','discard',0).run();
  const runCleanup=async()=>{
    const result=await mf.dispatchFetch(new URL(api).origin+'/cdn-cgi/handler/scheduled?cron=17%20*%20*%20*%20*');
    eq(result.status,200); await result.text();
  };
  await runCleanup();
  eq((await cleanupDb.prepare("SELECT COUNT(*) AS n FROM live_share_orphans WHERE owner_id LIKE 'synthetic-owner-%'").first()).n,5);
  await runCleanup();
  eq((await cleanupDb.prepare("SELECT COUNT(*) AS n FROM live_share_orphans WHERE owner_id LIKE 'synthetic-owner-%'").first()).n,0);
  eq(await cleanupR2.get(unknownKey),null);eq((await cleanupDb.prepare('SELECT state FROM live_share_orphans WHERE object_key=?').bind(unknownKey).first()).state,'fenced');
  eq(await (await cleanupR2.get(freshKey)).text(),'fresh object');eq((await cleanupDb.prepare('SELECT state FROM live_share_orphans WHERE object_key=?').bind(freshKey).first()).state,'pending');
  for(const key of retained)eq(!!await cleanupR2.get(key),true);
  eq((await dispatch(cleanPath+'/history','GET',owner)).versions.map(v=>v.revision),[1]);
  eq(JSON.parse(open(cleanKey.key,(await dispatch(cleanPath+'/content?'+params(cleanNext),'GET',owner)).content,aad(cleanDoc,cleanNext)).toString()),clientEdited);
  eq((await dispatch('/account/docs/'+originalId,'GET',owner)).revision,1);
  // Synthetic exact rollback with independent Worker configuration rotation.
  // Use only a private temporary local persistence directory; disposing the
  // old local Worker drains it before reattaching the same D1/R2 data.
  await mf.dispose();restoreScratch=await mkdtemp(resolve(tmpdir(),'typebridge-live-restore-'));
  const persistence={d1Persist:resolve(restoreScratch,'d1'),r2Persist:resolve(restoreScratch,'r2')};
  mf=setup(true,false,false,incarnation,persistence);
  const restoreDb=await mf.getD1Database('DB'),restoreR2=await mf.getR2Bucket('BLOBS');
  await migrate(restoreDb);
  await dispatch('/account/keys/recovery-code?base=0','PUT',owner,{keyId,wrapped:{method:'recovery-code',...wrappedMaster}});
  await dispatch('/account/docs/'+originalId+'?base=0&key='+keyId,'PUT',owner,privatePayload(1,'original','before'));
  const restoreOriginal=await dispatch('/account/docs/'+originalId,'GET',owner);
  const restoreDoc=id(),restoreKey=link(),restoreHead={id:restoreDoc,generation:id(),revision:1,commitId:id(),epoch:1},restorePath='/live/'+restoreDoc;
  await dispatch(restorePath,'POST',owner,{generation:restoreHead.generation,
    original:{id:originalId,revision:1,fingerprint:restoreOriginal.fingerprint},
    ...grant(restoreDoc,restoreHead.generation,1,originalId,restoreKey,'edit'),
    ...payload(restoreDoc,restoreHead,restoreKey,JSON.stringify(clientInitial))},201);
  const restoreNext={...restoreHead,revision:2,commitId:id()},restoreGuest='Live '+restoreKey.token;
  await dispatch(restorePath,'PUT',restoreGuest,{...head(restoreHead),...payload(restoreDoc,restoreNext,restoreKey,JSON.stringify(clientEdited))});
  const snapshot=await restoreDb.prepare('SELECT * FROM live_share_docs WHERE id=?').bind(restoreDoc).first();
  const readSnapshot=async db=>Object.fromEntries(await Promise.all(['live_share_incarnation','live_share_docs','live_share_commits','live_share_tokens','live_share_versions','live_share_orphans'].map(async table=>[table,(await db.prepare('SELECT * FROM '+table).all()).results])));
  const orphan='live/'+id()+'/'+id();
  await restoreDb.prepare("INSERT INTO live_share_orphans(object_key,incarnation,owner_id,state,since) VALUES(?,?,?,'discard',0)").bind(orphan,incarnation,'owner').run();
  await restoreR2.put(orphan,'old incarnation orphan');
  const snapshotD1=await readSnapshot(restoreDb),snapshotR2=(await restoreR2.list()).objects.map(o=>o.key).sort();
  await dispatch(restorePath+'/revoke','POST',owner,revokeScope(restoreHead,originalId));
  await dispatch(restorePath,'GET',restoreGuest,undefined,404);
  await restoreDb.prepare('DELETE FROM live_share_tokens WHERE token_hash=?').bind(snapshot.token_hash).run();
  await restoreDb.prepare('UPDATE live_share_docs SET token_hash=?,role=?,expires_at=?,updated_at=? WHERE id=?').bind(snapshot.token_hash,snapshot.role,snapshot.expires_at,snapshot.updated_at,restoreDoc).run();
  eq(await readSnapshot(restoreDb),snapshotD1);eq((await restoreR2.list()).objects.map(o=>o.key).sort(),snapshotR2);
  await dispatch(restorePath,'GET',restoreGuest); // same-config rollback remains indistinguishable
  await mf.dispose();mf=setup(true,false,true,rotatedIncarnation,persistence);
  const reopenedDb=await mf.getD1Database('DB'),reopenedR2=await mf.getR2Bucket('BLOBS');
  eq(await readSnapshot(reopenedDb),snapshotD1);
  const staleBack={...privatePayload(2,'old reviewed','no overwrite'),liveSaveBack:{id:restoreDoc,...head(restoreNext),grantPresent:true,fingerprint:restoreOriginal.fingerprint}};
  const backPath='/account/docs/'+originalId+'?base=1&key='+keyId+'&keepDeleted=1';
  for(const [path,method,auth,data] of [
    [restorePath,'GET',restoreGuest],[restorePath+'/content?'+params(restoreNext),'GET',restoreGuest],
    [restorePath,'GET',owner],[restorePath+'/history','GET',owner],[restorePath+'/history?'+params(restoreHead),'GET',owner],
    ['/live/by-original/'+originalId,'GET',owner],[restorePath,'PUT',restoreGuest,{}],[restorePath,'PUT',owner,{}],
    [restorePath+'/revoke','POST',owner,revokeScope(restoreHead,originalId)],[restorePath+'/reissue','POST',owner,{}],
    ['/live/'+id(),'POST',owner,{}],['/live/'+id()+'/continue','POST',owner,{}],[backPath,'PUT',owner,staleBack]
  ])eq((await dispatch(path,method,auth,data,503)).error,'live_unavailable');
  await runCleanup();eq(await readSnapshot(reopenedDb),snapshotD1);eq((await reopenedR2.list()).objects.map(o=>o.key).sort(),snapshotR2);
  await reopenedDb.prepare('UPDATE live_share_incarnation SET incarnation=? WHERE singleton=1').bind(rotatedIncarnation).run();
  // Deliberate local fixture reprovision alone never reauthorizes old rows.
  await dispatch(restorePath,'GET',restoreGuest,undefined,404);await dispatch(restorePath,'GET',owner,undefined,404);
  await dispatch(restorePath+'/history','GET',owner,undefined,404);
  eq((await dispatch('/live/by-original/'+originalId,'GET',owner)).copies,[]);
  await dispatch(backPath,'PUT',owner,staleBack,409);await runCleanup();
  eq(await (await reopenedR2.get(orphan)).text(),'old incarnation orphan');
  eq((await reopenedDb.prepare('SELECT * FROM live_share_docs WHERE id=?').bind(restoreDoc).first()).incarnation,incarnation);
  eq((await dispatch('/account/docs/'+originalId,'GET',owner)).revision,1);
  const newDoc=id(),newKey=link(),newHead={id:newDoc,generation:id(),revision:1,commitId:id(),epoch:1};
  await dispatch('/live/'+newDoc,'POST',owner,{generation:newHead.generation,
    original:{id:originalId,revision:1,fingerprint:restoreOriginal.fingerprint},
    ...grant(newDoc,newHead.generation,1,originalId,newKey,'edit'),
    ...payload(newDoc,newHead,newKey,JSON.stringify(clientInitial))},201);
  eq((await dispatch('/live/by-original/'+originalId,'GET',owner)).copies.map(c=>c.id),[newDoc]);
  await dispatch('/live/'+newDoc,'GET','Live '+newKey.token);
  await dispatch(backPath,'PUT',owner,privatePayload(2,'ordinary still works','ordinary'));
  eq((await dispatch('/account/docs/'+originalId,'GET',owner)).revision,2);
  process.stdout.write(`Miniflare ${version}: ${checks} actual local Worker/D1/R2 assertions passed\n`);
} finally {
  await mf?.dispose();
  if(restoreScratch)await rm(restoreScratch,{recursive:true,force:true});
}
