import {getD1} from '@/db';
import {
 adAccountKey,mappingKey,resolveAdApp,detectAdApp,UNCLASSIFIED,EXCLUDED,
 type AdReport,type AdUnit,type AttributionApp,
} from './marketing-attribution.mts';
import type {MarketingDay} from './marketing-format.mts';

type UnitRow={
 account_key:string;unit_id:string;platform:'google_ads'|'meta';external_id:string;
 campaign_id:string;campaign_name:string;adset_name:string|null;targets:string;
};
export type StoredAdDay={
 accountKey:string;unitId:string;campaignId:string;platform:'google_ads'|'meta';
 date:string;spend:number;currency:string;updatedAt:string;appId:string;
};

function chunks<T>(items:T[]):string[]{
 const out:string[]=[];let current:string[]=[];let size=2;
 const enc=new TextEncoder();
 for(const item of items){
  const s=JSON.stringify(item),n=enc.encode(s).length+1;
  if(current.length&&size+n>60000){out.push('['+current.join(',')+']');current=[];size=2;}
  current.push(s);size+=n;
 }
 if(current.length)out.push('['+current.join(',')+']');
 return out;
}

export async function saveAdReport(
 account:{platform:string;externalId:string},report:AdReport,startDate:string,endDate:string,
 legacy:{appId:string;label:string}[]=[],
){
 const db=getD1(),key=adAccountKey(account.platform,account.externalId),now=new Date().toISOString();
 const statements:D1PreparedStatement[]=[];
 for(const data of chunks(report.units)){
  statements.push(db.prepare(`INSERT INTO marketing_ad_units
   (account_key,unit_id,platform,external_id,campaign_id,campaign_name,adset_name,targets,updated_at)
   SELECT ?,json_extract(value,'$.unitId'),?,?,json_extract(value,'$.campaignId'),
    json_extract(value,'$.campaignName'),json_extract(value,'$.adsetName'),
    json_extract(value,'$.targets'),?
   FROM json_each(?) WHERE true
   ON CONFLICT(account_key,unit_id) DO UPDATE SET
    campaign_id=excluded.campaign_id,campaign_name=excluded.campaign_name,
    adset_name=excluded.adset_name,
    targets=CASE WHEN excluded.targets='[]' THEN marketing_ad_units.targets ELSE excluded.targets END,
    updated_at=excluded.updated_at`).bind(key,account.platform,account.externalId,now,data));
 }
 statements.push(db.prepare('DELETE FROM marketing_ad_daily WHERE account_key=? AND date BETWEEN ? AND ?').bind(key,startDate,endDate));
 for(const data of chunks(report.days.filter(d=>d.date>=startDate&&d.date<=endDate))){
  statements.push(db.prepare(`INSERT INTO marketing_ad_daily(account_key,unit_id,date,spend,currency,updated_at)
   SELECT ?,json_extract(value,'$.unitId'),json_extract(value,'$.date'),
    json_extract(value,'$.spend'),json_extract(value,'$.currency'),?
   FROM json_each(?) WHERE true`).bind(key,now,data));
 }
 // Replace account-wide costs written by the previous integration.
 for(const old of legacy){
  if(!old.appId)continue;
  statements.push(db.prepare(`DELETE FROM marketing_daily WHERE app_id=? AND source=? AND note=? AND date BETWEEN ? AND ?`)
   .bind(old.appId,account.platform,old.label,startDate,endDate));
 }
 if(legacy.some(old=>old.appId)){
  statements.push(db.prepare(`UPDATE marketing_accounts SET app_id='' WHERE platform=? AND external_id=?`).bind(account.platform,account.externalId));
 }
 await db.batch(statements);
}

export async function loadAttributionContext(){
 const db=getD1();
 const [a,m]=await Promise.all([
  db.prepare('SELECT id,android_pkg AS androidPkg,ios_bundle_id AS iosBundleId,apple_app_id AS appleAppId FROM apps').all<AttributionApp>(),
  db.prepare('SELECT account_key,scope,target_id,assignment FROM marketing_ad_mappings').all<{account_key:string;scope:string;target_id:string;assignment:string}>(),
 ]);
 const mappings=new Map(m.results.map(r=>[mappingKey(r.account_key,r.scope,r.target_id),r.assignment]));
 return {apps:a.results,mappings};
}

const toUnit=(r:UnitRow):AdUnit=>({
 unitId:r.unit_id,campaignId:r.campaign_id,campaignName:r.campaign_name,
 adsetName:r.adset_name,targets:JSON.parse(r.targets||'[]'),
});

export async function loadAdDays(startDate:string,endDate:string):Promise<StoredAdDay[]>{
 const db=getD1();
 const [rows,ctx]=await Promise.all([
  db.prepare(`SELECT u.*,d.date,d.spend,d.currency,d.updated_at AS day_updated
   FROM marketing_ad_daily d JOIN marketing_ad_units u
   ON u.account_key=d.account_key AND u.unit_id=d.unit_id
   WHERE d.date BETWEEN ? AND ? AND d.hidden=0`).bind(startDate,endDate)
   .all<UnitRow&{date:string;spend:number;currency:string;day_updated:string}>(),
  loadAttributionContext(),
 ]);
 const cache=new Map<string,string>();
 return rows.results.map(r=>{
  const k=JSON.stringify([r.account_key,r.unit_id]);
  if(!cache.has(k))cache.set(k,resolveAdApp(r.account_key,toUnit(r),ctx.apps,ctx.mappings).appId);
  return {accountKey:r.account_key,unitId:r.unit_id,campaignId:r.campaign_id,platform:r.platform,
   date:r.date,spend:r.spend,currency:r.currency,updatedAt:r.day_updated,appId:cache.get(k)!};
 });
}

export async function listAdCampaigns(startDate:string,endDate:string){
 const db=getD1();
 const [units,days,ctx]=await Promise.all([
  db.prepare('SELECT * FROM marketing_ad_units ORDER BY platform,external_id,campaign_name,adset_name').all<UnitRow>(),
  loadAdDays(startDate,endDate),
  loadAttributionContext(),
 ]);
 const totals=new Map<string,{spend:number;currency:string}>();
 for(const d of days){
  const k=JSON.stringify([d.accountKey,d.unitId]);
  const prev=totals.get(k);
  totals.set(k,{spend:(prev?.spend||0)+d.spend,currency:d.currency});
 }
 return units.results.map(r=>{
  const unit=toUnit(r);
  const resolved=resolveAdApp(r.account_key,unit,ctx.apps,ctx.mappings);
  const total=totals.get(JSON.stringify([r.account_key,r.unit_id]));
  return {
   ...unit,accountKey:r.account_key,platform:r.platform,externalId:r.external_id,
   appId:resolved.appId,mode:resolved.mode,autoAppId:detectAdApp(unit.targets,ctx.apps),
   campaignAssignment:ctx.mappings.get(mappingKey(r.account_key,'campaign',r.campaign_id))||'',
   unitAssignment:ctx.mappings.get(mappingKey(r.account_key,'unit',r.unit_id))||'',
   spend:total?.spend||0,currency:total?.currency||'USD',
  };
 });
}
export type AdCampaignView=Awaited<ReturnType<typeof listAdCampaigns>>[number];

export async function setAdMapping(accountKey:string,scope:'campaign'|'unit',targetId:string,assignment:string){
 const db=getD1();
 const column=scope==='campaign'?'campaign_id':'unit_id';
 const exists=await db.prepare(`SELECT 1 AS ok FROM marketing_ad_units WHERE account_key=? AND ${column}=? LIMIT 1`).bind(accountKey,targetId).first();
 if(!exists)throw Error('not_found');
 if(assignment&&assignment!==EXCLUDED){
  const app=await db.prepare('SELECT id FROM apps WHERE id=?').bind(assignment).first();
  if(!app)throw Error('invalid_app');
 }
 const statements:D1PreparedStatement[]=[];
 if(assignment){
  statements.push(db.prepare(`INSERT INTO marketing_ad_mappings(account_key,scope,target_id,assignment,updated_at)
   VALUES(?,?,?,?,?) ON CONFLICT(account_key,scope,target_id)
   DO UPDATE SET assignment=excluded.assignment,updated_at=excluded.updated_at`)
   .bind(accountKey,scope,targetId,assignment,new Date().toISOString()));
 }else{
  statements.push(db.prepare('DELETE FROM marketing_ad_mappings WHERE account_key=? AND scope=? AND target_id=?').bind(accountKey,scope,targetId));
 }
 // A campaign-wide choice applies to every ad set currently in that campaign.
 if(scope==='campaign'){
  statements.push(db.prepare(`DELETE FROM marketing_ad_mappings WHERE account_key=? AND scope='unit'
   AND target_id IN (SELECT unit_id FROM marketing_ad_units WHERE account_key=? AND campaign_id=?)`)
   .bind(accountKey,accountKey,targetId));
 }
 await db.batch(statements);
}

export function mergeMarketingDays(
 manual:(MarketingDay&{updatedAt?:string})[],ads:StoredAdDay[],
):MarketingDay[]{
 const key=(r:{appId:string;source:string;date:string})=>JSON.stringify([r.appId,r.source,r.date]);
 const synced=new Map<string,MarketingDay&{updatedAt:string}>();
 for(const d of ads){
  if(d.appId===EXCLUDED)continue;
  const k=key({appId:d.appId,source:d.platform,date:d.date});
  const prev=synced.get(k);
  if(prev){
   prev.spend+=d.spend;
   if(d.updatedAt>prev.updatedAt)prev.updatedAt=d.updatedAt;
  }else{
   synced.set(k,{appId:d.appId,source:d.platform,date:d.date,spend:d.spend,currency:d.currency,
    note:'캠페인별 자동 수집',updatedAt:d.updatedAt});
  }
 }
 const merged=new Map<string,MarketingDay>();
 for(const [k,v] of synced)merged.set(k,{appId:v.appId,source:v.source,date:v.date,spend:v.spend,currency:v.currency,note:v.note});
 for(const m of manual){
  const k=key(m),s=synced.get(k);
  // The most recent write wins, matching the previous overwrite behavior.
  if(!s||(m.updatedAt||'')>=s.updatedAt){
   merged.set(k,{appId:m.appId,source:m.source,date:m.date,spend:m.spend,currency:m.currency,note:m.note??null});
  }
 }
 return [...merged.values()];
}

export {UNCLASSIFIED};
