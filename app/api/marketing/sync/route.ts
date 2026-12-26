import {eq} from 'drizzle-orm';
import {getCurrentUser} from '@/worker/identity';
import {getDb} from '@/db';
import {marketingAccounts} from '@/db/schema';
import {envelopeConfig} from '@/lib/ga4-context';
import {unseal} from '@/lib/admob-crypto.mjs';
import {validateGoogleAdsCreds,fetchGoogleAdsCampaignSpend} from '@/lib/marketing-google.mts';
import {validateMetaAdsCreds,fetchMetaAdSetSpend} from '@/lib/marketing-meta.mts';
import {saveAdReport,loadAttributionContext} from '@/lib/marketing-ads-store.mts';
import {adAccountKey,resolveAdApp,UNCLASSIFIED,type AdReport} from '@/lib/marketing-attribution.mts';
export const dynamic='force-dynamic';
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store','Vary':'Cookie','X-Content-Type-Options':'nosniff'}});

export async function POST(req:Request){
 const user=await getCurrentUser();if(!user)return json({message:'로그인이 필요합니다.'},403);
 if(req.headers.get('origin')!==new URL(req.url).origin)return json({message:'잘못된 요청입니다.'},403);
 try{
  const body=await req.json() as Record<string,unknown>;
  const startDate=String(body.startDate||'');const endDate=String(body.endDate||'');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(startDate)||!/^\d{4}-\d{2}-\d{2}$/.test(endDate)||startDate>endDate){
   return json({message:'조회 기간(startDate·endDate)이 올바르지 않습니다.'},400);
  }
  const db=getDb();
  const all=await db.select().from(marketingAccounts).all();
  const accounts=body.accountId?all.filter(a=>a.id===String(body.accountId)):all;
  if(!accounts.length)return json({message:'동기화할 마케팅 계정이 없습니다.'},400);
  const config=envelopeConfig();
  const results:{id:string;platform:string;rows:number;error?:string}[]=[];
  const completed=new Set<string>();
  const unclassified=new Set<string>();
  const ctx=await loadAttributionContext();
  for(const acc of accounts){
   const key=adAccountKey(acc.platform,acc.externalId);
   if(completed.has(key))continue;
   try{
    const creds=await unseal(JSON.parse(acc.envelope),JSON.parse(config.privateKey),config.kid,'marketing');
    let report:AdReport;
    if(acc.platform==='google_ads'){
     report=await fetchGoogleAdsCampaignSpend(validateGoogleAdsCreds(creds),startDate,endDate);
    }else if(acc.platform==='meta'){
     report=await fetchMetaAdSetSpend(validateMetaAdsCreds(creds),startDate,endDate);
    }else{
     results.push({id:acc.id,platform:acc.platform,rows:0,error:'unsupported'});
     continue;
    }
    const same=all.filter(a=>adAccountKey(a.platform,a.externalId)===key);
    await saveAdReport(acc,report,startDate,endDate,same.map(a=>({appId:a.appId,label:a.label})));
    const now=new Date().toISOString();
    for(const a of same){
     await db.update(marketingAccounts).set({lastSyncAt:now,lastError:null,verifiedAt:now}).where(eq(marketingAccounts.id,a.id));
    }
    completed.add(key);
    for(const u of report.units){
     if(resolveAdApp(key,u,ctx.apps,ctx.mappings).appId===UNCLASSIFIED)unclassified.add(JSON.stringify([key,u.campaignId]));
    }
    results.push({id:acc.id,platform:acc.platform,rows:report.days.length});
   }catch(e){
    const code=e instanceof Error?e.message:'sync_failed';
    const message=({
     google_auth_failed:'Google OAuth 갱신 실패',
     google_ads_permission:'Google Ads 권한 부족',
     google_ads_bad_request:'Google Ads 요청 거부 (Google Cloud 프로젝트의 API 접근 권한·고객 ID 확인)',
     meta_permission:'Meta 토큰 권한 부족',
     meta_api_error:'Meta API 오류',
    } as Record<string,string>)[code]||code;
    await db.update(marketingAccounts).set({lastError:message}).where(eq(marketingAccounts.id,acc.id));
    results.push({id:acc.id,platform:acc.platform,rows:0,error:message});
   }
  }
  const ok=results.filter(r=>!r.error).length;
  return json({ok:true,results,message:`${ok}/${results.length}개 계정 동기화 · ${results.reduce((s,r)=>s+r.rows,0)}행${unclassified.size?` · 미분류 캠페인 ${unclassified.size}개`:''}`});
 }catch{return json({message:'마케팅 동기화에 실패했습니다.'},502);}
}
