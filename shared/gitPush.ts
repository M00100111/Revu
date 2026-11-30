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

export function pushArguments(row:GitPushRequest,notation:'full'|'short'='full'):string[] {
  // Execution uses qualified refs so a same-named tag can never be selected.
  const prefix=notation==='full'?'refs/heads/':'';
  const destination=prefix+row.target;
  const args=['push'];
  if(row.setUpstream)args.push('-u');
  if(row.force){
    if(!row.expectedSha)throw new Error('Force requires a confirmed remote branch SHA.');
    args.push('--force-with-lease='+destination+':'+row.expectedSha);
  }
  return [...args,row.remote,prefix+row.local+':'+destination];
}
