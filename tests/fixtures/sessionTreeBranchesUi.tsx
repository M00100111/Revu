import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import SessionTreeDialog from '../../src/SessionTreeDialog';
import ContextMenuHost from '../../src/ContextMenu';
import type {PiSessionTreeNode,PiTreeNavigationResponse} from '../../shared/piTypes';

const branches=Array.from({length:40},(_,index)=>({number:index+1,tipId:'tip-'+(index+1)}));
const node=(id:string,parentId:string|null,children:PiSessionTreeNode[]=[]):PiSessionTreeNode=>({
  entry:{id,parentId,type:'message',timestamp:'2026-01-01T01:00:00Z',message:{role:parentId?'assistant':'user',content:id}},children});
const tree=[node('start',null,branches.map(branch=>node(branch.tipId,'start')))];
tree[0].label='Existing label';
const snapshot:PiTreeNavigationResponse['snapshot']={sessionId:'session',projectId:'project',status:'idle',name:'Test',messages:[],
  thinkingLevel:'medium',availableThinkingLevels:[],autoCompactionEnabled:false,isCompacting:false};
const calls:number[]=[];
const changes:string[]=[],notices:string[]=[];
let current=1,busy=false,count=branches.length,finish:((cancelled:boolean)=>void)|undefined;
let rejectLabel=true,editing=false,liveLeafId='start',holdRead=false,release:(()=>void)|undefined;
Object.assign(window,{revu:{agent:{getSessionTree:async()=>{
  const leafId=liveLeafId;if(holdRead){holdRead=false;await new Promise<void>(resolve=>{release=resolve;});}
  return {ok:true,value:{tree,leafId}};
},setSessionEntryLabel:async()=>{
  if(rejectLabel){rejectLabel=false;return {ok:false,error:'Label failed'};}return {ok:true,value:{tree,leafId:'tip-'+current}};
}}},
  branchTest:{calls,changes,notices,render:(size:number,disabled:boolean,active:number)=>{count=size;busy=disabled;current=active;render();},
    live:(leafId:string,hold=false)=>{liveLeafId=leafId;holdRead=hold;render();},release:()=>release?.(),pending:()=>!!release,
    edit:(value:boolean)=>{editing=value;render();},
    finish:(cancelled=false)=>finish?.(cancelled)}});
const root=createRoot(document.body.appendChild(document.createElement('main')));
function render(){
  flushSync(()=>root.render(<><SessionTreeDialog projectId="project" sessionId="session" branches={branches.slice(0,count)} currentBranch={current}
    liveLeafId={liveLeafId} editingBranchTip={editing} branchSwitchDisabled={busy} onSwitchBranch={async number=>{
      calls.push(number);
      return new Promise(resolve=>{finish=cancelled=>{
        if(!cancelled){current=number;render();}
        resolve({snapshot,tree,leafId:'tip-'+number,cancelled});
      };});
    }} onClose={()=>{throw Error('unexpected close');}} onNavigated={()=>{throw Error('unexpected tree navigation');}}
    onEntriesChanged={()=>changes.push('changed')} notify={(_level,message)=>notices.push(message)} summaryNow={0} onOpenSummaryJson={()=>{}}/><ContextMenuHost/></>));
}
render();
