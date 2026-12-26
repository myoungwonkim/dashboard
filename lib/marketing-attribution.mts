export const UNCLASSIFIED='__unclassified__';
export const EXCLUDED='__excluded__';

export type AdTarget={store:'android'|'ios'|'unknown';id:string};
export type AdUnit={
 unitId:string;campaignId:string;campaignName:string;adsetName?:string|null;targets:AdTarget[];
};
export type AdDaily={unitId:string;date:string;spend:number;currency:string};
export type AdReport={units:AdUnit[];days:AdDaily[]};
export type AttributionApp={id:string;androidPkg:string|null;iosBundleId:string|null;appleAppId:string|null};
export type AdMapping={accountKey:string;scope:'campaign'|'unit';targetId:string;assignment:string};

export const adAccountKey=(platform:string,externalId:string)=>`${platform}:${externalId}`;

export function storeTarget(raw:string):AdTarget{
 try{
  const u=new URL(raw);
  const host=u.hostname.toLowerCase();
  if(u.protocol==='market:'||host==='play.google.com'||host==='market.android.com'){
   const id=u.searchParams.get('id');
   if(id)return {store:'android',id};
  }
  if(['apps.apple.com','itunes.apple.com'].includes(host)){
   const id=u.pathname.match(/(?:^|\/)id(\d+)(?:\/|$)/)?.[1];
   if(id)return {store:'ios',id};
  }
 }catch{}
 return {store:'unknown',id:raw};
}

export function detectAdApp(targets:AdTarget[],apps:AttributionApp[]):string|null{
 if(!targets.length)return null;
 const found=new Set<string>();
 for(const t of targets){
  const matches=apps.filter(a=>{
   if(t.store==='android')return !!a.androidPkg&&a.androidPkg===t.id;
   if(t.store==='ios')return (!!a.appleAppId&&a.appleAppId===t.id)||(!!a.iosBundleId&&a.iosBundleId===t.id);
   return false;
  });
  if(matches.length!==1)return null;
  found.add(matches[0].id);
 }
 return found.size===1?[...found][0]:null;
}

export function resolveAdApp(
 accountKey:string,unit:Pick<AdUnit,'unitId'|'campaignId'|'targets'>,
 apps:AttributionApp[],mappings:Map<string,string>,
):{appId:string;mode:'auto'|'manual'|'unclassified'|'excluded'}{
 const manual=mappings.get(mappingKey(accountKey,'unit',unit.unitId))??mappings.get(mappingKey(accountKey,'campaign',unit.campaignId));
 if(manual===EXCLUDED)return {appId:EXCLUDED,mode:'excluded'};
 if(manual&&apps.some(a=>a.id===manual))return {appId:manual,mode:'manual'};
 const auto=detectAdApp(unit.targets,apps);
 return auto?{appId:auto,mode:'auto'}:{appId:UNCLASSIFIED,mode:'unclassified'};
}

export const mappingKey=(accountKey:string,scope:string,targetId:string)=>JSON.stringify([accountKey,scope,targetId]);
