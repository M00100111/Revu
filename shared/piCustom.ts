export const costFields=['input','output','cacheRead','cacheWrite'] as const;
export interface CustomModel {
  sourceId?:string;
  id:string;
  name?:string;
  reasoning?:boolean;
  input?:('text'|'image')[];
  contextWindow?:number;
  maxTokens?:number;
  cost?:Record<typeof costFields[number],number>;
}

export interface CustomProvider {
  revision?:string;
  id:string;
  name:string;
  baseUrl:string;
  api:string;
  apiKey?:string;
  keyPreview?:string;
  headers:{name:string;value?:string}[];
  models:CustomModel[];
}

export interface CustomCatalog {
  apis:string[];
  providers:CustomProvider[];
  reserved:{id:string;name:string}[];
}

export type CustomAction=
  | {type:'list'}
  | {type:'save';provider:CustomProvider}
  | {type:'remove';id:string;revision:string};

export function customId(name:string,taken:string[]){
  if(!name.trim())return '';
  const base=name.toLowerCase().normalize('NFKD').replace(/\p{M}/gu,'').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')||'provider';
  const used=new Set(taken.map(id=>id.toLowerCase()));
  let id=base;
  for(let suffix=2;used.has(id);suffix++)id=base+'-'+suffix;
  return id;
}
