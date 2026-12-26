import {getCurrentUser} from '@/worker/identity';
import {listAdCampaigns,setAdMapping} from '@/lib/marketing-ads-store.mts';
export const dynamic='force-dynamic';
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store','Vary':'Cookie','X-Content-Type-Options':'nosniff'}});

export async function GET(req:Request){
 if(!await getCurrentUser())return json({message:'로그인이 필요합니다.'},403);
 try{
  const url=new URL(req.url);
  const startDate=url.searchParams.get('startDate')||'';
  const endDate=url.searchParams.get('endDate')||'';
  if(!/^\d{4}-\d{2}-\d{2}$/.test(startDate)||!/^\d{4}-\d{2}-\d{2}$/.test(endDate)||startDate>endDate){
   return json({message:'기간이 올바르지 않습니다.'},400);
  }
  return json({campaigns:await listAdCampaigns(startDate,endDate)});
 }catch{return json({message:'캠페인 목록을 불러오지 못했습니다.'},502);}
}

export async function POST(req:Request){
 if(!await getCurrentUser())return json({message:'로그인이 필요합니다.'},403);
 if(req.headers.get('origin')!==new URL(req.url).origin)return json({message:'잘못된 요청입니다.'},403);
 try{
  const b=await req.json() as Record<string,unknown>;
  if(typeof b.accountKey!=='string'||typeof b.targetId!=='string'||typeof b.assignment!=='string'||(b.scope!=='campaign'&&b.scope!=='unit')){
   return json({message:'캠페인 연결 설정을 확인해 주세요.'},400);
  }
  await setAdMapping(b.accountKey,b.scope,b.targetId,b.assignment);
  return json({ok:true,message:'캠페인 연결을 저장했습니다.'});
 }catch(e){
  const code=e instanceof Error?e.message:'';
  if(code==='not_found'||code==='invalid_app')return json({message:'캠페인 또는 앱을 찾을 수 없습니다.'},400);
  return json({message:'캠페인 연결을 저장하지 못했습니다.'},502);
 }
}
