import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {randomToken,passwordHash} from '../worker/auth.mts';
import {detectAdApp,storeTarget} from '../lib/marketing-attribution.mts';
import {fetchMetaAdSetSpend} from '../lib/marketing-meta.mts';

const date='2026-12-25';
const play=id=>`https://play.google.com/store/apps/details?id=${id}&hl=ko`;

test('ad targets match registered store identifiers and leave ambiguous targets unclassified',()=>{
 const apps=[
  {id:'bazi',androidPkg:'com.bazi',iosBundleId:'com.bazi.ios',appleAppId:'111'},
  {id:'sudoku',androidPkg:'com.sudoku',iosBundleId:null,appleAppId:'222'},
 ];
 assert.equal(detectAdApp([storeTarget(play('com.sudoku'))],apps),'sudoku');
 assert.equal(detectAdApp([storeTarget('https://apps.apple.com/kr/app/example/id111')],apps),'bazi');
 assert.equal(detectAdApp([storeTarget(play('com.bazi')),storeTarget('https://itunes.apple.com/app/id111')],apps),'bazi');
 assert.equal(detectAdApp([storeTarget(play('com.bazi')),storeTarget(play('com.sudoku'))],apps),null);
 assert.equal(detectAdApp([storeTarget('https://example.com/?id=com.sudoku')],apps),null);
 assert.equal(detectAdApp([],apps),null);
 assert.equal(detectAdApp([storeTarget(play('com.bazi'))],[...apps,{...apps[0],id:'duplicate'}]),null);
});

function metaMock(url,options,state={}){
 const u=new URL(url);
 assert.equal(new Headers(options?.headers).get('Authorization'),'Bearer meta-token');
 const p=u.searchParams;
 if(u.pathname.endsWith('/insights')){
  if(p.get('level')==='account')return Response.json({data:[{date_start:date,spend:state.empty?'0':'16',account_currency:'USD'}]});
  if(state.empty)return Response.json({data:[]});
  if(p.get('filtering'))return Response.json({data:[{date_start:date,adset_id:'14',adset_name:'Archived',campaign_id:'c3',campaign_name:'Archived campaign',spend:'4',account_currency:'USD'}]});
  if(!p.get('after'))return Response.json({
   data:[
    {date_start:date,adset_id:'11',adset_name:'Bazi set',campaign_id:'c1',campaign_name:'Mixed campaign',spend:'3',account_currency:'USD'},
   ],
   paging:{next:'https://graph.facebook.com/next',cursors:{after:'page2'}},
  });
  return Response.json({data:[
   {date_start:date,adset_id:'12',adset_name:'Sudoku set',campaign_id:'c1',campaign_name:'Mixed campaign',spend:'5',account_currency:'USD'},
   {date_start:date,adset_id:'13',adset_name:'Web set',campaign_id:'c2',campaign_name:'Meta web',spend:'2',account_currency:'USD'},
  ]});
 }
 if(u.pathname.endsWith('/adsets')){
  if(p.get('effective_status'))return Response.json({data:[
   {id:'14',name:'Archived',campaign:{id:'c3',name:'Archived campaign',promoted_object:{object_store_url:play('com.nolsoopgames.sudoku')}}},
  ]});
  return Response.json({data:[
   {id:'11',name:'Bazi set',promoted_object:{object_store_url:play('com.nolsoopgames.bazi')},campaign:{id:'c1',name:'Mixed campaign'}},
   {id:'12',name:'Sudoku set',promoted_object:{object_store_url:play('com.nolsoopgames.sudoku')},campaign:{id:'c1',name:'Mixed campaign'}},
   {id:'13',name:'Web set',campaign:{id:'c2',name:'Meta web'}},
  ]});
 }
 throw Error('Unexpected Meta request '+u.pathname);
}

test('Meta fetches paginated ad sets, archived ads and remaining account spend',async()=>{
 const original=globalThis.fetch;
 try{
  globalThis.fetch=async(url,options)=>metaMock(url,options);
  const r=await fetchMetaAdSetSpend({access_token:'meta-token',ad_account_id:'act_123'},date,date);
  assert.equal(r.days.reduce((n,d)=>n+d.spend,0),16);
  assert.equal(r.days.find(d=>d.unitId==='__remainder__').spend,2);
  assert.equal(r.units.find(u=>u.unitId==='14').targets[0].id,'com.nolsoopgames.sudoku');
 }finally{globalThis.fetch=original;}
});

test('shared ad accounts split costs across apps and persist campaign assignments',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'marketing-tests-'));
 const original=globalThis.fetch;
 const sql=new DatabaseSync(':memory:');
 try{
  const bundle=await build({entryPoints:['worker/index.ts'],bundle:true,platform:'node',format:'esm',write:false,plugins:[{name:'test-cloudflare-binding',setup(b){
   b.onResolve({filter:/^cloudflare:workers$/},()=>({path:'binding',namespace:'test'}));
   b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export const env=new Proxy({}, {get:(_,key)=>globalThis.__testEnv[key]});',loader:'js'}));
  }}]});
  await writeFile(join(dir,'worker.mjs'),bundle.outputFiles[0].text);
  const {default:worker}=await import(pathToFileURL(join(dir,'worker.mjs')));
  for(const f of readdirSync('migrations').filter(f=>f.endsWith('.sql')).sort())sql.exec(readFileSync(join('migrations',f),'utf8'));
  sql.exec(`INSERT INTO apps(id,name,created_at,updated_at) VALUES ('ua-lab','UA Lab','2026-12-01','2026-12-01')`);
  const DB={
   prepare(q){
    let args=[];
    const stmt={
     bind(...v){args=v;assert.ok(args.length<=100);return stmt;},
     async first(col){const r=sql.prepare(q).get(...args);return r?(col?r[col]:r):null;},
     async all(){return {results:sql.prepare(q).all(...args),success:true,meta:{}};},
     async raw(){const s=sql.prepare(q);s.setReturnArrays(true);return s.all(...args);},
     async run(){const r=sql.prepare(q).run(...args);return {success:true,results:[],meta:{changes:Number(r.changes)}};},
    };
    return stmt;
   },
   async batch(statements){
    sql.exec('BEGIN');
    try{const out=[];for(const s of statements)out.push(await s.run());sql.exec('COMMIT');return out;}
    catch(e){sql.exec('ROLLBACK');throw e;}
   },
  };
  const pair=await crypto.subtle.generateKey({name:'RSA-OAEP',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['encrypt','decrypt']);
  const salt=randomToken();
  const env={DB,ASSETS:{fetch:async()=>new Response('asset')},
   DASHBOARD_ACCOUNT:JSON.stringify({username:'owner',salt,hash:await passwordHash('a-unique-long-password',salt)}),
   GA4_ENVELOPE_PRIVATE_KEY:JSON.stringify(await crypto.subtle.exportKey('jwk',pair.privateKey)),
   GA4_ENVELOPE_PUBLIC_KEY:JSON.stringify(await crypto.subtle.exportKey('jwk',pair.publicKey)),
   GA4_ENVELOPE_KEY_ID:'test'};
  globalThis.__testEnv=env;
  const origin='https://dashboard.nolsoopgames.com';
  const login=await worker.fetch(new Request(origin+'/api/auth/login',{method:'POST',headers:{origin},body:'username=owner&password=a-unique-long-password'}),env);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  async function call(path,body){
   const r=await worker.fetch(new Request(origin+path,{method:body===undefined?'GET':'POST',headers:{origin,cookie,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})}),env);
   const v=await r.json();
   assert.equal(r.status,200,JSON.stringify(v));
   return v;
  }
  const state={empty:false,fail:false};
  globalThis.fetch=async(url,options)=>{
   url=String(url);
   if(url==='https://oauth2.googleapis.com/token')return Response.json({access_token:'access'});
   if(url.includes('googleads.googleapis.com')){
    if(state.fail)return new Response('fail',{status:500});
    const row=(id,name,appId,cost)=>({campaign:{id,name,...(appId?{appCampaignSetting:{appId,appStore:'GOOGLE_APP_STORE'}}:{})},segments:{date},metrics:{costMicros:String(cost*1e6)}});
    return Response.json([{results:state.empty?[]:[
     row('1','Google Bazi','com.nolsoopgames.bazi',10),
     row('2','Google Sudoku','com.nolsoopgames.sudoku',20),
     row('3','Google Web',null,7),
    ]}]);
   }
   if(url.includes('graph.facebook.com'))return metaMock(url,options,state);
   throw Error('Unexpected request');
  };

  const google={platform:'google_ads',creds:{client_id:'a',client_secret:'b',refresh_token:'c',customer_id:'1234567890'}};
  const meta={platform:'meta',creds:{access_token:'meta-token',ad_account_id:'act_123'}};
  await call('/api/marketing/setup',google);
  await call('/api/marketing/setup',{...google,appId:'sudoku'});
  await call('/api/marketing/setup',meta);
  assert.equal((await call('/api/marketing/setup')).accounts.length,2);

  const range={startDate:date,endDate:date};
  const sync=await call('/api/marketing/sync',range);
  assert.ok(sync.results.every(r=>!r.error),JSON.stringify(sync));
  const costs=async()=>{
   const v=await call('/api/marketing',range);
   return {rows:Object.fromEntries(v.data.rows.map(r=>[`${r.source}:${r.appId}`,r.spend])),unclassified:v.data.unclassified.reduce((n,d)=>n+d.spend,0)};
  };
  assert.deepEqual(await costs(),{rows:{'google_ads:bazi':10,'google_ads:sudoku':20,'meta:bazi':3,'meta:sudoku':9},unclassified:11});

  const campaigns=async()=>(await call(`/api/marketing/campaigns?startDate=${date}&endDate=${date}`)).campaigns;
  const map=(accountKey,scope,targetId,assignment)=>call('/api/marketing/campaigns',{accountKey,scope,targetId,assignment});
  await map('google_ads:1234567890','campaign','3','ua-lab');
  await map('meta:act_123','campaign','c2','__excluded__');
  await map('meta:act_123','unit','11','sudoku');
  assert.deepEqual((await costs()).rows,{'google_ads:bazi':10,'google_ads:sudoku':20,'google_ads:ua-lab':7,'meta:sudoku':12});

  // Repeated synchronization replaces previous values and retains manual assignments.
  await call('/api/marketing/sync',range);
  assert.deepEqual(await costs(),{rows:{'google_ads:bazi':10,'google_ads:sudoku':20,'google_ads:ua-lab':7,'meta:sudoku':12},unclassified:2});

  await map('meta:act_123','campaign','c1','');
  assert.equal((await costs()).rows['meta:bazi'],3);

  // A second ad account adds to the same app instead of overwriting it.
  await call('/api/marketing/setup',{...google,creds:{...google.creds,customer_id:'9876543210'}});
  await call('/api/marketing/sync',range);
  assert.equal((await costs()).rows['google_ads:bazi'],20);

  // Manual edits override synced costs until the next synchronization.
  await new Promise(r=>setTimeout(r,5));
  await call('/api/marketing/upload',{row:{date,appId:'bazi',source:'google_ads',spend:99}});
  assert.equal((await costs()).rows['google_ads:bazi'],99);
  await new Promise(r=>setTimeout(r,5));
  await call('/api/marketing/sync',range);
  assert.equal((await costs()).rows['google_ads:bazi'],20);

  await call('/api/marketing/upload',{action:'delete',key:{date,appId:'bazi',source:'google_ads'}});
  assert.equal((await costs()).rows['google_ads:bazi'],undefined);

  state.fail=true;
  const failed=await call('/api/marketing/sync',range);
  assert.ok(failed.results.some(r=>r.error));
  assert.equal((await costs()).rows['google_ads:sudoku'],40);
  state.fail=false;

  state.empty=true;
  await call('/api/marketing/sync',range);
  assert.deepEqual(await costs(),{rows:{},unclassified:0});
  assert.equal((await campaigns()).find(c=>c.accountKey==='google_ads:1234567890'&&c.campaignId==='3').appId,'ua-lab');
 }finally{
  globalThis.fetch=original;
  sql.close();
  await rm(dir,{recursive:true,force:true});
 }
});
