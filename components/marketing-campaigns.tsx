import {useEffect,useMemo,useState} from 'react';
import type {AppRecord} from '@/lib/apps';
import type {AdCampaignView} from '@/lib/marketing-ads-store.mts';
import {EXCLUDED,UNCLASSIFIED} from '@/lib/marketing-attribution.mts';
import {fmtSpend} from '@/lib/marketing-format.mts';
import MetricTable from './metric-table';

type Group={
 key:string;accountKey:string;campaignId:string;name:string;
 platform:'google_ads'|'meta';externalId:string;units:AdCampaignView[];
 spend:number;currency:string;unclassified:number;
};

export default function MarketingCampaigns({apps,startDate,endDate,revision,onChanged}:{
 apps:AppRecord[];startDate:string;endDate:string;revision:number;onChanged:()=>Promise<void>|void;
}){
 const [units,setUnits]=useState<AdCampaignView[]>([]);
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState('');
 const [onlyUnclassified,setOnlyUnclassified]=useState(false);
 const [reload,setReload]=useState(0);

 useEffect(()=>{
  const controller=new AbortController();
  if(!startDate||!endDate||startDate>endDate)return;
  const q=new URLSearchParams({startDate,endDate});
  fetch(`/api/marketing/campaigns?${q}`,{cache:'no-store',signal:controller.signal})
   .then(async r=>{const v=await r.json() as {campaigns?:AdCampaignView[];message?:string};if(!r.ok)throw Error(v.message||'캠페인 목록을 불러오지 못했습니다.');setUnits(v.campaigns||[]);})
   .catch(e=>{if(!controller.signal.aborted)setMessage(e instanceof Error?e.message:'캠페인 목록을 불러오지 못했습니다.');});
  return ()=>controller.abort();
 },[startDate,endDate,revision,reload]);

 const groups=useMemo(()=>{
  const map=new Map<string,Group>();
  for(const u of units){
   const key=JSON.stringify([u.accountKey,u.campaignId]);
   let g=map.get(key);
   if(!g){
    g={key,accountKey:u.accountKey,campaignId:u.campaignId,name:u.campaignName,platform:u.platform,externalId:u.externalId,units:[],spend:0,currency:u.currency,unclassified:0};
    map.set(key,g);
   }
   g.units.push(u);g.spend+=u.spend;
   if(u.appId===UNCLASSIFIED)g.unclassified++;
  }
  return [...map.values()].sort((a,b)=>Number(b.unclassified>0)-Number(a.unclassified>0)||b.spend-a.spend||a.name.localeCompare(b.name));
 },[units]);

 const appName=(id:string)=>id===UNCLASSIFIED?'미분류':id===EXCLUDED?'집계 제외':apps.find(a=>a.id===id)?.name||id;

 async function save(g:Group,scope:'campaign'|'unit',targetId:string,assignment:string){
  setBusy(true);setMessage('');
  try{
   const r=await fetch('/api/marketing/campaigns',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({accountKey:g.accountKey,scope,targetId,assignment})});
   const v=await r.json() as {message?:string};
   if(!r.ok)throw Error(v.message||'캠페인 연결을 저장하지 못했습니다.');
   setMessage(v.message||'캠페인 연결을 저장했습니다.');
   setReload(n=>n+1);
   await onChanged();
  }catch(e){setMessage(e instanceof Error?e.message:'캠페인 연결을 저장하지 못했습니다.');}
  finally{setBusy(false);}
 }

 function options(current:string){
  return <>
   {apps.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}
   {current&&current!==EXCLUDED&&!apps.some(a=>a.id===current)&&<option value={current}>{current}</option>}
   <option value={EXCLUDED}>집계 제외</option>
  </>;
 }

 if(!units.length&&!message)return null;
 const unclassifiedCount=groups.filter(g=>g.unclassified>0).length;
 const visible=onlyUnclassified?groups.filter(g=>g.unclassified>0):groups;

 return <div className="marketing-campaigns" id="marketing-campaigns">
  <div className="sectiontitle">
   <h2>캠페인별 앱 연결</h2>
   <label className="marketing-campaign-filter"><input type="checkbox" checked={onlyUnclassified} onChange={e=>setOnlyUnclassified(e.target.checked)}/> 미분류만 보기 ({unclassifiedCount})</label>
  </div>
  <p className="note">{startDate} ~ {endDate} · 미분류 비용은 앱별 비용에 포함되지 않습니다.</p>
  {message&&<p role="status" className="note">{message}</p>}
  <MetricTable<Group>
   rows={visible}
   rowKey={g=>g.key}
   tableClassName="dense marketing-campaigns-table"
   columns={[
    {key:'name',label:'캠페인',className:'cell-text',get:g=>g.name,render:g=><>
      <strong>{g.name}</strong>
      <div className="marketing-campaign-sub">{g.platform==='meta'?'Meta':'Google Ads'} · {g.externalId}</div>
      {g.platform==='meta'&&g.units.length>1&&<details className="marketing-adsets">
       <summary>광고 세트 {g.units.length}개</summary>
       {g.units.map(u=><div className="marketing-adset" key={u.unitId}>
        <div>{u.adsetName||u.unitId}<div className="marketing-campaign-sub">{appName(u.appId)} · {fmtSpend(u.spend,u.currency)}</div></div>
        <select aria-label={`${g.name} / ${u.adsetName||u.unitId} 앱 연결`} disabled={busy} value={u.unitAssignment}
         onChange={e=>void save(g,'unit',u.unitId,e.target.value)}>
         <option value="">캠페인 설정 따르기</option>
         {options(u.unitAssignment)}
        </select>
       </div>)}
      </details>}
      {g.platform==='meta'&&g.units.length===1&&g.units[0].adsetName&&<div className="marketing-campaign-sub">{g.units[0].adsetName}</div>}
    </>},
    {key:'target',label:'광고 대상',className:'cell-text',get:g=>[...new Set(g.units.flatMap(u=>u.targets.map(t=>t.id)))].join(', '),
     render:g=>[...new Set(g.units.flatMap(u=>u.targets.map(t=>t.id)))].join(', ')||'—'},
    {key:'spend',label:'비용',get:g=>g.spend,render:g=>fmtSpend(g.spend,g.currency)},
    {key:'app',label:'귀속 앱',className:'cell-text',get:g=>[...new Set(g.units.map(u=>appName(u.appId)))].join(', '),
     render:g=>{
      const assigned=[...new Set(g.units.map(u=>u.appId))];
      const current=g.units[0].campaignAssignment;
      return <div>
       <select aria-label={`${g.name} 앱 연결`} disabled={busy} value={current} onChange={e=>void save(g,'campaign',g.campaignId,e.target.value)}>
        <option value="">자동 분류</option>
        {options(current)}
       </select>
       <div className={'marketing-campaign-sub'+(g.unclassified?' marketing-unclassified':'')}>
        {assigned.map(appName).join(', ')}
       </div>
      </div>;
     }},
   ]}
  />
 </div>;
}
