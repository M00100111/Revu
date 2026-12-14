import type {ChangedFile,FileComparison,ReviewThread} from '../shared/githubChanges';
import type {PullDetail} from '../shared/githubPullRequests';
import {parseGitHubPatch,type ParsedPatch} from '../shared/githubPatch';
import {comparisonKey,describe,type ChangesData} from './githubChangesData';

export interface GitHubDiffSource {
  projectId:string;
  repo:string;
  detail:PullDetail;
  range?:FileComparison;
  label:string;
  file:ChangedFile;
  remote:ChangesData;
  url:string;
}
export type GitHubDiffDocument=GitHubDiffSource & ParsedPatch & {id:string};
export type DiffThread=ReviewThread & {chunkId?:string;position?:number};

export function diffCommit({range,detail}:GitHubDiffSource){
  return range ? range.kind==='commit'?range.sha:range.head : detail.headSha;
}

const previews=new WeakMap<ChangesData,Map<string,Promise<ParsedPatch>>>();
async function fetchPatch({repo,detail,file,range}:GitHubDiffSource){
  const {headSha,baseSha,number}=detail;
  const result=await window.revu.github.pullDiff(repo,number,{path:file.path,headSha,baseSha,range});
  if('data' in result)return parseGitHubPatch(file.path,result.data);
  const reasons={binary:'Binary file',large:'This file is too large to preview.',encoding:'Unsupported file encoding.'};
  if(result.error==='binary'||result.error==='large'||result.error==='encoding'){
    return parseGitHubPatch(file.path,{reason:reasons[result.error],text:'',deleted:file.status==='DELETED',status:file.status});
  }
  throw Object.assign(new Error(describe(result,'Unable to load this file. Try refreshing.').message),
    {accessDenied:result.error==='inaccessible'&&!result.reason});
}

export async function loadGitHubDiff(source:GitHubDiffSource):Promise<GitHubDiffDocument>{
  const {repo,detail,file,range,remote,projectId}=source;
  const id='revu-github:pr:'+JSON.stringify([projectId,repo,detail.number,detail.baseSha,detail.headSha,comparisonKey(range),file.path]);
  let cache=previews.get(remote);
  if(!cache)previews.set(remote,cache=new Map());
  const task=cache.get(id)??fetchPatch(source);
  cache.delete(id);
  if(cache.size>=12)cache.delete(cache.keys().next().value!);
  cache.set(id,task);
  try{return {...source,id,...await task};}
  catch(error){
    if(cache.get(id)===task)cache.delete(id);
    throw error;
  }
}

export function threadState(thread:ReviewThread){
  return thread.comments?.some(comment=>comment.pending)?'pending':thread.resolved?'resolved':'unresolved';
}

// GitHub reports current coordinates against the PR head and original coordinates
// against the reviewed commit. Never attach an obsolete thread to a reused line.
export function threadsForDiff(doc:GitHubDiffDocument):DiffThread[]{
  const sha=diffCommit(doc);
  const current=sha===doc.detail.headSha&&(!doc.remote.all||doc.remote.all.headSha===sha);
  const result:DiffThread[]=[];
  for(const thread of doc.remote.threads??[]){
    if(thread.path!==doc.file.path&&(doc.file.status!=='RENAMED'||thread.path!==doc.file.previousPath))continue;
    if(thread.fileLevel){result.push({...thread,position:0});continue;}
    const original=thread.originalSha===sha&&(thread.outdated||!current||!thread.line);
    if(!original&&(thread.outdated||!current))continue;
    const line=original?thread.originalLine:thread.line;
    const startLine=original?thread.originalStartLine:thread.startLine;
    const side=thread.side??'RIGHT';
    const row=line&&(side==='LEFT'?doc.left:doc.right).get(line);
    if(!row)continue;
    result.push({...thread,line,side,startLine,chunkId:row.chunkId,position:row.displayLine});
  }
  return result;
}
