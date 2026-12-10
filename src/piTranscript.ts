import type {PiSessionEntry} from '../shared/piTypes';

const obj=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'?value as Record<string,unknown>:{};
function key(message:unknown){
  const m=obj(message);
  return [m.role,m.timestamp,m.toolCallId??m.revuDeliveryId??m.customType??''].join(':');
}
function droppedThinking(message:unknown){
  const diagnostics=obj(message).diagnostics;
  if(!Array.isArray(diagnostics))return 0;
  return diagnostics.reduce((count,diagnostic)=>{
    const changes=obj(diagnostic.details).transformations;
    return count+(diagnostic.type==='anthropic_input_transformations'&&Array.isArray(changes)?changes.filter(c=>obj(c).type==='thinking_dropped').length:0);
  },0);
}
function callNotices(entry:PiSessionEntry,previousDrops:number){
  const message=obj(entry.message),miss=obj(entry.cacheMiss),notices:string[]=[];
  const drops=droppedThinking(message);
  if(drops>previousDrops)notices.push(`Anthropic dropped ${drops} thinking block${drops===1?'':'s'} (details in session)`);
  const tokens=Number(miss.missedTokens),cost=Number(miss.missedCost);
  if(message.stopReason!=='aborted'&&message.stopReason!=='error'&&(tokens>=20000||cost>=0.1)){
    const idle=Number(miss.idleMs);
    const reason=miss.modelChanged?' after model switch':idle>=300000?` after ${Math.round(idle/60000)}m idle`:'';
    const amount=tokens>=1000000?`${Number((tokens/1000000).toFixed(1))}m`:`${Number((tokens/1000).toFixed(1))}k`;
    notices.push(`Cache miss${reason}: ${amount} tokens re-billed${cost>=0.01?` (~$${cost.toFixed(2)})`:''}`);
  }
  return notices;
}

// Context messages omit usage entries. Keep each warm attached to its preceding
// branch entry, including when compaction removes that entry from the visible context.
export function transcriptNodes(messages:unknown[],branch:PiSessionEntry[],showWarm:boolean){
  type Anchor={notices?:string[];warms:PiSessionEntry[]};
  const anchors=new Map<string,Anchor[]>(),leading:Anchor={warms:[]};
  let anchor=leading,previousDrops=0;
  for(const entry of branch){
    if(entry.type==='usage'&&entry.kind==='cache_warm'){
      if(showWarm)anchor.warms.push(entry);
      continue;
    }
    let message=entry.message;
    if(entry.type==='compaction'||entry.type==='branch_summary'||entry.type==='custom_message'){
      message={role:entry.type==='compaction'?'compactionSummary':entry.type==='branch_summary'?'branchSummary':'custom',
        timestamp:Date.parse(entry.timestamp),customType:entry.customType};
    }
    if(!message)continue;
    anchor={warms:[]};
    if(obj(message).role==='assistant'){anchor.notices=callNotices(entry,previousDrops);previousDrops=droppedThinking(message);}
    const id=key(message),group=anchors.get(id);
    if(group)group.push(anchor);else anchors.set(id,[anchor]);
  }
  const result:{message?:unknown;notices?:string[];warm?:PiSessionEntry}[]=leading.warms.map(warm=>({warm}));
  for(const message of messages){
    const match=anchors.get(key(message))?.shift();
    result.push({message,notices:match?.notices});
    for(const warm of match?.warms??[])result.push({warm});
  }
  return result;
}
