import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import SessionTreeDialog from '../../src/SessionTreeDialog';
import ContextMenuHost from '../../src/ContextMenu';
import type {PiSessionTreeNode,PiTreeNavigationResponse} from '../../shared/piTypes';

let branches=Array.from({length:40},(_,index)=>({number:index+1,tipId:'tip-'+(index+1)}));
const node=(id:string,parentId:string|null,children:PiSessionTreeNode[]=[]):PiSessionTreeNode=>({
  entry:{id,parentId,type:'message',timestamp:'2026-01-01T01:00:00Z',message:{role:parentId?'assistant':'user',content:id}},children});
let tree=[node('start',null,branches.map(branch=>node(branch.tipId,'start')))],scenario='numbers';
tree[0].label='Existing label';
const snapshot:PiTreeNavigationResponse['snapshot']={sessionId:'session',projectId:'project',status:'idle',name:'Test',messages:[],
  thinkingLevel:'medium',availableThinkingLevels:[],autoCompactionEnabled:false,isCompacting:false};
const calls:number[]=[];
const changes:string[]=[],notices:string[]=[];
let current=1,busy=false,count=branches.length,finish:((cancelled:boolean)=>void)|undefined;
let rejectLabel=true,editing=false,liveLeafId='start',holdRead=false,release:(()=>void)|undefined;
function showNestedTree(){
  const byId=new Map<string,PiSessionTreeNode>();
  const add=(id:string,parentId:string|null,role:'user'|'assistant',content:string,label?:string)=>{
    const item=node(id,parentId);item.entry.message={role,content};item.label=label;
    if(label)item.labelTimestamp='2026-12-09T10:18:00+08:00';
    byId.set(id,item);if(parentId)byId.get(parentId)!.children.push(item);
  };
  add('request',null,'user','整理一下工作区路径的显示规则。');
  add('rules','request','assistant','空间充足时显示完整路径，空间不足时显示目录名。');
  add('platforms','rules','user','Windows 和 WSL 都按这个规则处理。');
  add('agreed','platforms','assistant','两种分隔符都支持，悬停仍能看到原始路径。','显示规则');
  add('guide','agreed','user','把这条规则写进 README。');
  add('outline','guide','assistant','先说明宽窗和窄窗的区别，再给一段路径示例。');
  add('example','outline','user','用 Test1 说明目录名是怎么取的。');
  add('answer','example','assistant','README 示例已补充，末尾有反斜杠时也能识别。');
  add('check','answer','user','再验证一次，从窄屏拉回宽屏能恢复全路径吗？');
  add('done','check','assistant','已验证。拉宽后恢复完整路径，输入框中的草稿保留。');
  add('english','outline','user','给英文版也配一个例子。');
  add('english-done','english','assistant','英文说明已同步，示例已归档。');
  add('tests','agreed','user','先跑一次独立窗口测试。');
  add('testing','tests','assistant','已分别验证主窗口、独立窗口和重新停靠。');
  add('command','testing','user','把测试命令也记下来。');
  add('test-done','command','assistant','测试命令和预期结果已归档。');
  tree=[byId.get('request')!];branches=['done','english-done','test-done'].map((tipId,i)=>({number:i+1,tipId}));
  scenario='nested';current=1;count=branches.length;liveLeafId='done';busy=false;editing=false;render();
}
Object.assign(window,{revu:{agent:{getSessionTree:async()=>{
  const leafId=liveLeafId;if(holdRead){holdRead=false;await new Promise<void>(resolve=>{release=resolve;});}
  return {ok:true,value:{tree,leafId}};
},setSessionEntryLabel:async()=>{
  if(rejectLabel){rejectLabel=false;return {ok:false,error:'Label failed'};}return {ok:true,value:{tree,leafId:'tip-'+current}};
}}},
  branchTest:{calls,changes,notices,render:(size:number,disabled:boolean,active:number)=>{count=size;busy=disabled;current=active;render();},
    live:(leafId:string,hold=false)=>{liveLeafId=leafId;holdRead=hold;render();},release:()=>release?.(),pending:()=>!!release,
    edit:(value:boolean)=>{editing=value;render();},showNestedTree,
    finish:(cancelled=false)=>finish?.(cancelled)}});
const root=createRoot(document.body.appendChild(document.createElement('main')));
function render(){
  flushSync(()=>root.render(<><SessionTreeDialog key={scenario} projectId="project" sessionId="session" branches={branches.slice(0,count)} currentBranch={current}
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
