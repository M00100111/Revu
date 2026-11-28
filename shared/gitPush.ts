export interface GitPushRequest {
  local:string;
  remote:string;
  target:string;
  setUpstream:boolean;
  force:boolean;
  expectedSha:string|null;
}

export interface GitPushResult {
  local:string;
  error?:string;
  remoteState?:{sha:string|null;ahead:number|null;behind:number|null};
}

export function pushArguments(row:GitPushRequest):string[] {
  const destination='refs/heads/'+row.target;
  const args=['push'];
  if(row.setUpstream)args.push('-u');
  if(row.force){
    if(!row.expectedSha)throw new Error('Force requires a confirmed remote branch SHA.');
    args.push('--force-with-lease='+destination+':'+row.expectedSha);
  }
  // Both sides are explicitly heads: a tag may have the same name, even on a
  // remote where the destination branch has never been published.
  return [...args,row.remote,'refs/heads/'+row.local+':'+destination];
}
