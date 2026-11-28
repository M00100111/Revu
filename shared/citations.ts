import type {ConflictChoice} from './gitConflicts';
import type {ChunkKind,ReviewRecord} from './types';

export interface CiteRange {startLine:number;startColumn:number;endLine:number;endColumn:number}
export interface SelectionSnapshot extends CiteRange {customType?:'cite';path:string;text:string;language:string;wholeLines?:boolean}
interface ChunkSnapshot {
  path:string;
  language:string;
  startLine:number;
  endLine:number;
  text?:never;
}
export interface DiffSide {text:string; startLine:number; lineCount:number}
export interface DiffSnapshot extends ChunkSnapshot {
  customType:'cite_diff';
  kind:ChunkKind;
  reviewState:'pending'|ReviewRecord['decision'];
  before:DiffSide;
  after:DiffSide;
}
export interface ConflictSnapshotSide {label:string; text:string}
export interface ConflictSnapshot extends ChunkSnapshot {
  customType:'cite_conflict';
  current:ConflictSnapshotSide;
  incoming:ConflictSnapshotSide;
  base?:ConflictSnapshotSide;
  choice?:Lowercase<ConflictChoice>;
  result?:string;
}
export type CitationSnapshot=SelectionSnapshot|DiffSnapshot|ConflictSnapshot;
export type DraftSelection=CitationSnapshot & {offset:number};
export interface CiteTarget {path:string;directory?:boolean;line?:number;lastLine?:number;snapshot?:CitationSnapshot}
export interface CiteRequest {projectId:string;path:string;directory?:boolean;selection?:CitationSnapshot}
export interface CiteInput {text:string;deliveryId:string;selections:DraftSelection[]}
type LineRange={startLine:number;endLine:number;endColumn?:number};
export const lastSelectedLine=(range:LineRange)=>Math.max(range.startLine,range.endLine-(range.endColumn===1?1:0));
export const referenceText=(path:string,range?:LineRange)=>`@${JSON.stringify(path)}`+(range?`#L${range.startLine}`+(lastSelectedLine(range)>range.startLine?`-L${lastSelectedLine(range)}`:''):'');
const slashPath=(path:string)=>path.replaceAll('\\','/');
const absolutePath=(path:string)=>/^(?:[a-z]:\/|\/)/i.test(path);
export function projectRelativePath(root:string,path:string){
  const base=slashPath(root).replace(/\/$/,''),value=slashPath(path);
  const windows=/^(?:[a-z]:|\/\/)/i.test(base);
  const left=windows?base.toLowerCase():base,right=windows?value.toLowerCase():value;
  if(left===right)return '';
  return right.startsWith(left+'/')?value.slice(base.length+1):undefined;
}
export function citePath(sourceRoot:string,chatRoot:string,request:CiteRequest){
  const local=slashPath(request.path),base=slashPath(sourceRoot).replace(/\/$/,''),full=local==='.'?base:base+'/'+local;
  const path=(sourceRoot===chatRoot?local:full).replace(/\/$/,'');
  return path+(request.directory?'/':'');
}
export function locateCitation<Project extends {root:string}>(path:string,chat:Project,projects:Project[]){
  const value=slashPath(path);
  if(!absolutePath(value))return {project:chat,path:value};
  for(const project of [...projects].sort((first,second)=>second.root.length-first.root.length)){
    const relative=projectRelativePath(project.root,value);if(relative!==undefined)return {project,path:relative};
  }
  return {project:undefined,path:value};
}
export function references(text:string){
  return Array.from(text.matchAll(/@(?:"((?:[^"\\\n]|\\.)+)"|“([^”\r\n]+)”)(?:#L([1-9]\d*)(?:-L([1-9]\d*))?)?/g)).flatMap(match=>{
    try{const path:string=match[2]??JSON.parse('"'+match[1]+'"');return [{offset:match.index,raw:match[0],path,directory:path.endsWith('/'),line:match[3]?Number(match[3]):undefined,lastLine:match[4]?Number(match[4]):match[3]?Number(match[3]):undefined}];}catch{return [];}
  });
}
export type CitationReference=ReturnType<typeof references>[number];
export const copyReference=(ref:CitationReference)=>'@'+JSON.stringify(ref.path)+(ref.line?'#L'+ref.line+(ref.lastLine!==ref.line?'-L'+ref.lastLine:''):'');

export type CitationType='cite'|'cite_diff'|'cite_conflict';
export const isCitationType=(value:unknown):value is CitationType=>value==='cite'||value==='cite_diff'||value==='cite_conflict';
const object=(value:unknown):value is Record<string,unknown>=>!!value && typeof value==='object' && !Array.isArray(value);
const integer=(value:unknown,min:number):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=min;
const diffSide=(side:unknown)=>object(side)&&typeof side.text==='string'&&integer(side.startLine,1)&&integer(side.lineCount,0);
const conflictSide=(side:unknown)=>object(side)&&typeof side.text==='string'&&typeof side.label==='string';

export function isCitationSnapshot(value:unknown):value is CitationSnapshot {
  if(!object(value)||typeof value.path!=='string'||!value.path||value.path.includes('\0')||
     typeof value.language!=='string'||!integer(value.startLine,1)||!integer(value.endLine,value.startLine))return false;
  switch(value.customType){
    case undefined: case 'cite':
      return typeof value.text==='string'&&integer(value.startColumn,1)&&integer(value.endColumn,1)&&
        (value.wholeLines===undefined||typeof value.wholeLines==='boolean');
    case 'cite_diff':
      return (value.kind==='add'||value.kind==='modify'||value.kind==='delete')&&
        (value.reviewState==='pending'||value.reviewState==='accepted'||value.reviewState==='rejected')&&diffSide(value.before)&&diffSide(value.after);
    case 'cite_conflict':
      return conflictSide(value.current)&&conflictSide(value.incoming)&&(value.base===undefined||conflictSide(value.base))&&
        (value.choice===undefined?value.result===undefined:
          (value.choice==='current'||value.choice==='incoming'||value.choice==='both')&&typeof value.result==='string');
    default:return false;
  }
}

// In the saved Pi session each code string lives once, in the message content
// that was sent to the model. Metadata holds indexes into that content.
export function decodeCitationMessage(message:unknown):DraftSelection[] {
  if(!object(message)||message.display!==false||!isCitationType(message.customType)||
     !Array.isArray(message.content)||!object(message.details)||!Array.isArray(message.details.selections))return [];
  const content:unknown[]=message.content;
  const textAt=(index:unknown,offset:unknown=0)=>{
    const part=integer(index,0)?content[index]:undefined;
    return object(part)&&part.type==='text'&&typeof part.text==='string'&&integer(offset,0)&&offset<=part.text.length?
      part.text.slice(offset):undefined;
  };
  const side=(value:unknown)=>{
    if(!object(value))return;
    const {contentIndex,textOffset,...meta}=value;
    return {...meta,text:textAt(contentIndex,textOffset)};
  };
  const items:DraftSelection[]=[];
  for(const meta of message.details.selections){
    if(!object(meta)||!integer(meta.offset,0))continue;
    const {offset,contentIndex,textOffset,...fields}=meta;
    let snapshot:unknown;
    switch(message.customType){
      case 'cite': snapshot={...fields,text:textAt(contentIndex,textOffset)};break;
      case 'cite_diff': snapshot={...fields,customType:'cite_diff',before:side(fields.before),after:side(fields.after)};break;
      case 'cite_conflict': snapshot={...fields,customType:'cite_conflict',current:side(fields.current),incoming:side(fields.incoming),
        ...(fields.base!==undefined?{base:side(fields.base)}:{}),
        ...(object(fields.result)?{result:textAt(fields.result.contentIndex,fields.result.textOffset)}:{})};break;
    }
    if(isCitationSnapshot(snapshot))items.push({...snapshot,offset});
  }
  return items;
}

export function shiftSelections(before:string,after:string,items:DraftSelection[],editEnd?:number){
  if(before===after)return items;
  let prefix=0,suffix=0;const delta=after.length-before.length;
  if(editEnd===undefined)while(prefix<Math.min(before.length,after.length)&&before[prefix]===after[prefix])prefix++;
  const suffixLimit=Math.min(before.length,after.length-(editEnd??0));
  while(suffix<suffixLimit&&suffix<Math.min(before.length,after.length)-prefix&&before[before.length-1-suffix]===after[after.length-1-suffix])suffix++;
  while(prefix<Math.min(before.length,after.length)-suffix&&before[prefix]===after[prefix])prefix++;
  return items.flatMap(item=>{const size=referenceText(item.path,item).length;
    if(item.offset+size<=prefix)return [item];if(item.offset>=before.length-suffix)return [{...item,offset:item.offset+delta}];return [];
  }).filter(item=>after.startsWith(referenceText(item.path,item),item.offset));
}
const envelope='\u001eRevuInput/1:';
export function packInput(text:string,items:DraftSelection[]){
  if(!items.length&&!text.startsWith(envelope))return text;
  return envelope+JSON.stringify({deliveryId:crypto.randomUUID(),text,selections:items.filter(item=>text.startsWith(referenceText(item.path,item),item.offset)).sort((first,second)=>first.offset-second.offset)} satisfies CiteInput);
}
export function unpackInput(value:string):CiteInput|undefined{
  if(!value.startsWith(envelope))return;
  try{
    const item=JSON.parse(value.slice(envelope.length));
    if(typeof item.text==='string'&&typeof item.deliveryId==='string'&&Array.isArray(item.selections)&&
       item.selections.every((selection:unknown)=>object(selection)&&integer(selection.offset,0)&&isCitationSnapshot(selection)))return item;
  }catch{}
}
export const inputText=(value:string)=>unpackInput(value)?.text??value;
