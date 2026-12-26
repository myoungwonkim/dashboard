import {storeTarget,type AdReport,type AdUnit,type AdDaily,type AdTarget} from './marketing-attribution.mts';
/** Meta Marketing API — daily spend for an ad account. */

export type MetaAdsCreds={
 access_token:string;
 ad_account_id:string; // with or without act_
};

export function normalizeAdAccountId(raw:string){
 const v=String(raw||'').trim();
 if(!v)return '';
 return v.startsWith('act_')?v:`act_${v.replace(/\D/g,'')}`;
}

export function validateMetaAdsCreds(raw:unknown):MetaAdsCreds{
 const o=raw as Record<string,unknown>;
 if(!o||typeof o!=='object')throw Error('invalid_meta');
 const access_token=String(o.access_token||'').trim();
 const ad_account_id=normalizeAdAccountId(String(o.ad_account_id||''));
 if(!access_token||!ad_account_id.startsWith('act_'))throw Error('invalid_meta');
 return {access_token,ad_account_id};
}

type Promoted={application_id?:string;object_store_url?:string;object_store_urls?:string[]};
type MetaRow={
 id?:string;name?:string;date_start?:string;spend?:string;account_currency?:string;
 adset_id?:string;adset_name?:string;campaign_id?:string;campaign_name?:string;
 promoted_object?:Promoted;campaign?:{id?:string;name?:string;promoted_object?:Promoted};
};

async function metaGet(c:MetaAdsCreds,path:string,params:Record<string,string>):Promise<any>{
 const url=new URL(`https://graph.facebook.com/v21.0/${path}`);
 for(const [k,v] of Object.entries(params))url.searchParams.set(k,v);
 const res=await fetch(url.toString(),{headers:{Authorization:`Bearer ${c.access_token}`},signal:AbortSignal.timeout(30000)});
 if(!res.ok){
  if(res.status===401||res.status===403)throw Error('meta_permission');
  throw Error(`meta_http_${res.status}`);
 }
 const body=await res.json() as any;
 if(body.error)throw Error('meta_api_error');
 return body;
}

async function metaList(c:MetaAdsCreds,edge:string,params:Record<string,string>):Promise<MetaRow[]>{
 const rows:MetaRow[]=[];
 const seen=new Set<string>();
 let after='';
 do{
  const body=await metaGet(c,`${encodeURIComponent(c.ad_account_id)}/${edge}`,{...params,limit:'500',...(after?{after}:{})});
  if(!Array.isArray(body.data))throw Error('meta_api_error');
  rows.push(...body.data);
  if(!body.paging?.next)break;
  after=String(body.paging?.cursors?.after||'');
  if(!after||seen.has(after))throw Error('meta_api_error');
  seen.add(after);
 }while(after);
 return rows;
}

function promotedTargets(p?:Promoted):AdTarget[]{
 if(!p)return [];
 const urls=[...(p.object_store_url?[p.object_store_url]:[]),...(p.object_store_urls||[])];
 const unique=new Map<string,AdTarget>();
 for(const url of urls){const t=storeTarget(url);unique.set(JSON.stringify(t),t);}
 if(!unique.size&&p.application_id)unique.set('app',{store:'unknown',id:`Meta app ${p.application_id}`});
 return [...unique.values()];
}

export async function fetchMetaAdSetSpend(c:MetaAdsCreds,startDate:string,endDate:string):Promise<AdReport>{
 const common={time_increment:'1',time_range:JSON.stringify({since:startDate,until:endDate})};
 const detail={...common,level:'adset',fields:'adset_id,adset_name,campaign_id,campaign_name,spend,account_currency'};
 const [totals,active]=await Promise.all([
  metaList(c,'insights',{...common,level:'account',fields:'spend,account_currency'}),
  metaList(c,'insights',detail),
 ]);
 const sum=(rows:MetaRow[])=>rows.reduce((n,r)=>n+Number(r.spend||0),0);
 let archived:MetaRow[]=[];
 if(sum(totals)-sum(active)>0.005){
  try{
   archived=await metaList(c,'insights',{...detail,filtering:JSON.stringify([{field:'adset.effective_status',operator:'IN',value:['ARCHIVED']}])});
  }catch(e){
   // If the archived breakdown is unsupported, account totals preserve the remaining spend.
   if(!(e instanceof Error)||e.message!=='meta_http_400')throw e;
  }
 }

 const units=new Map<string,AdUnit>();
 const days=new Map<string,AdDaily>();
 for(const row of [...active,...archived]){
  const spend=Number(row.spend||0);
  if(!row.date_start||!Number.isFinite(spend)||spend===0)continue;
  if(!row.adset_id)throw Error('meta_api_error');
  const id=String(row.adset_id);
  const campaignId=String(row.campaign_id||id);
  units.set(id,{unitId:id,campaignId,campaignName:row.campaign_name||campaignId,adsetName:row.adset_name||id,targets:[]});
  days.set(JSON.stringify([id,row.date_start]),{unitId:id,date:row.date_start,spend,currency:(row.account_currency||'USD').toUpperCase()});
 }

 if(units.size){
  const fields='id,name,promoted_object,campaign{id,name,promoted_object}';
  const metadata=new Map<string,MetaRow>();
  const add=(rows:MetaRow[])=>{for(const r of rows)if(r.id)metadata.set(String(r.id),r);};
  add(await metaList(c,'adsets',{fields}));
  if([...units.keys()].some(id=>!metadata.has(id))){
   add(await metaList(c,'adsets',{fields,effective_status:JSON.stringify(['ARCHIVED'])}));
  }
  const missing=[...units.keys()].filter(id=>!metadata.has(id));
  // Deleted ad sets can still be read individually. Remaining ones can be assigned manually.
  for(let i=0;i<Math.min(missing.length,20);i+=5){
   await Promise.all(missing.slice(i,Math.min(i+5,20)).map(async id=>{
    try{add([await metaGet(c,encodeURIComponent(id),{fields}) as MetaRow]);}
    catch(e){
     if(e instanceof Error&&(e.message==='meta_permission'))throw e;
     // Keep the spend as unclassified when Meta no longer exposes this ad set.
    }
   }));
  }
  for(const unit of units.values()){
   const m=metadata.get(unit.unitId);
   if(!m)continue;
   const own=promotedTargets(m.promoted_object);
   unit.targets=own.length?own:promotedTargets(m.campaign?.promoted_object);
   if(m.campaign?.id)unit.campaignId=String(m.campaign.id);
   if(m.campaign?.name)unit.campaignName=m.campaign.name;
   if(m.name)unit.adsetName=m.name;
  }
 }

 // Meta omits deleted objects from some breakdowns. Preserve any remaining account spend.
 const detailed=new Map<string,number>();
 for(const d of days.values())detailed.set(d.date,(detailed.get(d.date)||0)+d.spend);
 for(const row of totals){
  if(!row.date_start)continue;
  const total=Number(row.spend||0);
  const diff=total-(detailed.get(row.date_start)||0);
  if(Number.isFinite(diff)&&diff>0.005){
   const id='__remainder__';
   units.set(id,{unitId:id,campaignId:id,campaignName:'세부 내역이 없는 광고 (삭제된 광고 등)',targets:[]});
   days.set(JSON.stringify([id,row.date_start]),{unitId:id,date:row.date_start,spend:Math.round(diff*1000000)/1000000,currency:(row.account_currency||'USD').toUpperCase()});
  }
 }
 return {units:[...units.values()],days:[...days.values()]};
}
