const attachments=new WeakMap();
export function decodeInput(wire){if(wire===undefined)return;const prefix='\u001eRevuInput/1:';if(typeof wire!=='string'||!wire.startsWith(prefix))throw new Error('Invalid citation envelope');return {...JSON.parse(wire.slice(prefix.length)),wire};}

export function bindCitation(user,input){
  if(!input?.selections.length)return user;
  user.revuDeliveryId=input.deliveryId;
  const expanded=user.content[0].text,original=input.text;let suffix=0;
  while(suffix<Math.min(original.length,expanded.length)&&original[original.length-1-suffix]===expanded[expanded.length-1-suffix])suffix++;
  const messages=new Map();
  for(const [index,selection] of input.selections.entries()){
    const customType=selection.customType??'cite';
    if(!['cite','cite_diff','cite_conflict'].includes(customType))throw new Error('Unsupported citation type.');
    if(!messages.has(customType))messages.set(customType,{role:'custom',customType,display:false,content:[],
      details:{version:1,deliveryId:input.deliveryId,selections:[]},timestamp:user.timestamp});
    const message=messages.get(customType);
    const offset=selection.offset>=original.length-suffix?selection.offset+expanded.length-original.length:selection.offset;
    message.details.selections.push(encodeSelection(message.content,selection,offset,index+1));
  }
  attachments.set(user,{wire:input.wire,messages:[...messages.values()]});
  return user;
}

function encodeSelection(content,selection,offset,ordinal){
  const {path,language,startLine,endLine}=selection;
  const common={path,language,startLine,endLine,offset};
  const append=text=>content.push({type:'text',text})-1;
  // Keep empty/whitespace-only sides valid for providers that reject empty
  // text parts. The offset preserves even the exact whitespace in the snapshot.
  const section=(heading,text)=>{
    const prefix=heading+':\n';
    return {contentIndex:append(prefix+text),textOffset:prefix.length};
  };
  const location=JSON.stringify(path)+' (lines '+startLine+'–'+endLine+', '+language+')';
  if(selection.customType==='cite_diff'){
    const {kind,reviewState}=selection;
    append('Diff reference #'+ordinal+' from '+location+'; change: '+kind+'; review: '+reviewState+'.');
    const side=(label,{text,startLine,lineCount})=>({startLine,lineCount,
      ...section(label+' (start line '+startLine+', '+lineCount+' lines)',text)});
    return {...common,kind,reviewState,before:side('Before',selection.before),after:side('After',selection.after)};
  }
  if(selection.customType==='cite_conflict'){
    const {current,base,incoming,choice,result}=selection;
    append('Conflict reference #'+ordinal+' from '+location+(choice?'; resolved with '+choice+'.':'; pending.'));
    const side=(name,{label,text})=>({label,...section(name+' ('+JSON.stringify(label)+')',text)});
    const meta={...common,current:side('Current',current),...(base?{base:side('Base',base)}:{}),incoming:side('Incoming',incoming)};
    if(choice){meta.choice=choice;meta.result=section('Saved result ('+choice+')',result);}
    return meta;
  }
  const {startColumn,endColumn,wholeLines,text}=selection;
  const title=`Editor selection #${ordinal} from ${JSON.stringify(path)} (start ${startLine}:${startColumn}, end exclusive ${endLine}:${endColumn}; ${language})`;
  let code;
  if(text.trim()){append(title+':');code={contentIndex:append(text)};}
  else code=section(title,text);
  return {...common,startColumn,endColumn,...(wholeLines!==undefined?{wholeLines}:{}),...code};
}

export function expandCitations(messages){return messages.flatMap(user=>{const attachment=attachments.get(user);return attachment?[user,...attachment.messages]:[user];});}
export function citationQueueKey(user){return attachments.get(user)?.wire;}
export function withdrawInput(session,kind,index,expected){
  if(kind!=='steering'&&kind!=='followUp')return false;
  const visible=kind==='steering'?session._steeringMessages:session._followUpMessages;
  const pending=(kind==='steering'?session.agent.steeringQueue:session.agent.followUpQueue).messages;
  if(!Number.isInteger(index)||visible[index]!==expected)return false;
  const users=pending.filter(message=>message.role==='user');const position=index-(visible.length-users.length),message=users[position];
  if(!message||(citationQueueKey(message)??message.content?.[0]?.text)!==expected)return false;
  pending.splice(pending.indexOf(message),1);visible.splice(index,1);session._emitQueueUpdate();return true;
}
export function linkCitation(user,entryId){
  const attachment=attachments.get(user);
  if(!attachment)return;
  for(const message of attachment.messages)message.details.userEntryId=entryId;
  attachments.delete(user);
}
