import {Fragment,useEffect,useMemo,useRef,useState,type MouseEvent,type ReactNode} from 'react';
import {branchCommand,type GitBranchAction,type GitBranches as Branches} from '../shared/gitBranches';
import type {GitWorktreeBranch as Branch} from '../shared/gitWorktreeCreate';
import {formatGitCommand} from '../shared/gitPage';
import type {GitIntegrationDialogAction} from '../shared/gitIntegration';
import {showContextMenu,type RevuContextMenuItem} from './ContextMenu';
import GitBranchDialog,{type BranchDialogAction} from './GitBranchDialog';
import GitDialog,{gitErrorText} from './GitDialog';
import type {Project} from '../shared/types';
import Icon from './Icon';
import './GitBranches.css';

interface Props {
  projectId:string; branches:Branches; onChanged:()=>void; onSwitched:()=>void; onPush:()=>void;
  onIntegration:(action:GitIntegrationDialogAction)=>void;
  onWorktree:(branch:Branch)=>void;
  onOpenWorktree:(project:Project)=>void;
  onProjectChange:(project:Project)=>void;
  notify:(level:'info'|'warning'|'error',message:string)=>void;
}
interface TreeNode {label:string; path:string; branch?:Branch; children:Map<string,TreeNode>}

function buildTree(branches:Branch[]) {
  const root=new Map<string,TreeNode>();
  for(const branch of branches){
    let children=root,path='';
    const parts=branch.name.split('/');
    for(const [i,label] of parts.entries()){
      path=path?path+'/'+label:label;
      let node=children.get(label);
      if(!node){node={label,path,children:new Map()};children.set(label,node);}
      if(i===parts.length-1)node.branch=branch;
      children=node.children;
    }
  }
  return root;
}

const primaryRank=(node:TreeNode)=>node.branch&&node.path==='main'?0:node.branch&&node.path==='master'?1:2;
const fullName=(branch:Branch)=>'remote' in branch?branch.remote+'/'+branch.name:branch.name;
type MenuAction='Open'|'Switch'|'Checkout'|'Worktree'|'Merge'|'Rebase'|'Pull'|'Push'|'Upstream'|'Pin'|'Unpin'|'Copy'|'Rename'|'Delete';

export default function GitBranches({projectId,branches,onChanged,onSwitched,onPush,onIntegration,onWorktree,onOpenWorktree,onProjectChange,notify}:Props){
  const [folded,setFolded]=useState<Set<string>>(()=>new Set());
  const [selectedRemote,setSelectedRemote]=useState('');
  const [menuRow,setMenuRow]=useState<{key:string}|null>(null);
  const [openTarget,setOpenTarget]=useState<{name:string;path:string}|null>(null);
  const [dialog,setDialog]=useState<BranchDialogAction|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const running=useRef(false);
  const mounted=useRef(false);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  const localTree=useMemo(()=>buildTree(branches.local),[branches.local]);
  const remoteTrees=useMemo(()=>branches.remotes.map(remote=>({
    name:remote.name,tree:buildTree(remote.branches.map(branch=>({...branch,remote:remote.name}))),
  })),[branches.remotes]);
  const pinned=branches.local.filter(branch=>branch.pinned);
  const toggle=(key:string)=>setFolded(previous=>{
    const next=new Set(previous);
    if(next.has(key))next.delete(key);else next.add(key);
    return next;
  });
  function openDialog(action:BranchDialogAction){setError('');setDialog(action);}
  async function execute(action:GitBranchAction,fromDialog=false){
    if(running.current||!mounted.current)return;
    running.current=true;setBusy(true);setError('');
    try{
      await window.revu.git.branchAction(projectId,action);
      if(!mounted.current)return;
      setDialog(null);
      if(action.type==='switch'||action.type==='checkout')onSwitched();
      if(action.type==='rename')notify('info','Branch renamed.');
      if(action.type==='upstream')notify('info','Upstream updated.');
      if(action.type==='delete'||action.type==='deleteRemote')notify('info','Branch deleted.');
    }catch(issue){
      if(!mounted.current)return;
      if(fromDialog)setError(gitErrorText(issue));else notify('error',gitErrorText(issue));
    }finally{
      running.current=false;
      if(mounted.current){setBusy(false);onChanged();}
    }
  }
  const checkout=(branch:Branch):Extract<GitBranchAction,{type:'checkout'}>=>({
    type:'checkout',from:branch.name,name:'remote' in branch?branch.name:'',
    ...('remote' in branch?{remote:branch.remote}:{}),
  });
  async function openTree(name:string,path:string,mode:'activate'|'confirm'|'openInFiles'){
    if(running.current)return;
    running.current=true;setBusy(true);
    try{
      const project=await window.revu.git.openBranchWorktree(projectId,name,path,mode==='activate');
      if(!mounted.current)return;
      if(!project){setOpenTarget({name,path});return;}
      setOpenTarget(null);
      if(mode==='openInFiles')onOpenWorktree(project);
      else onProjectChange(project);
    }catch(issue){
      if(mounted.current){
        setOpenTarget(null);
        const message=gitErrorText(issue);
        notify(message.startsWith('Worktree directory is unavailable:')?'warning':'error',message);
        onChanged();
      }
    }finally{running.current=false;if(mounted.current)setBusy(false);}
  }
  function activate(branch:Branch){
    if(running.current)return;
    if('remote' in branch)openDialog(checkout(branch));
    else if(branch.worktree)void openTree(branch.name,branch.worktree.path,'activate');
    else if(branch.name!==branches.current)void execute({type:'switch',name:branch.name});
  }
  async function openMenu(event:MouseEvent,branch:Branch,key:string){
    const name=branch.name,remote='remote' in branch;
    setSelectedRemote(remote?key:'');
    const tree=remote?undefined:branch.worktree;
    const isCurrent=!remote&&branches.current===name;
    const source=checkout(branch);
    const deletion:BranchDialogAction=remote?{type:'deleteRemote',name,remote:branch.remote}:{type:'delete',name,force:false};
    const command=(action:GitBranchAction)=>formatGitCommand(branchCommand(action,branches));
    const checkoutItem={id:'Checkout' as const,label:'Checkout',title:command({...source,name:source.name||'<new-branch>'})};
    const deleteItem={id:'Delete' as const,label:'Delete',disabled:isCurrent,title:command(deletion)};
    const pin:MenuAction=!remote&&branch.pinned?'Unpin':'Pin';
    const upstreamRemote=!remote&&branches.remotes.some(item=>item.name===branch.upstream?.remote)?branch.upstream!.remote:
      branches.remotes.find(item=>item.name==='origin')?.name??branches.remotes[0]?.name??'';
    const upstream:BranchDialogAction={type:'upstream',name,remote:upstreamRemote,branch:!remote&&upstreamRemote===branch.upstream?.remote?branch.upstream.branch:''};
    const worktreeItem={id:'Worktree' as const,label:'Worktree',title:'git worktree add'};
    const entries:RevuContextMenuItem<MenuAction>[]=remote?[checkoutItem,worktreeItem,deleteItem]:[
      ...(tree?[{id:'Open' as const,label:'Open',disabled:!tree.accessible,title:tree.path}]:[]),
      {id:'Switch',label:'Switch',disabled:isCurrent||!!tree,title:command({type:'switch',name})},checkoutItem,
      worktreeItem,
      {id:'Merge',label:'Merge',title:formatGitCommand(['merge',remote?name:branch.startPoint])},
      {id:'Rebase',label:'Rebase',title:formatGitCommand(['rebase',remote?name:branch.startPoint])},
      {id:'Pull',label:'Pull',title:'git pull',disabled:!isCurrent},
      {id:'Push',label:'Push',title:'git push'},{id:'Upstream',label:'Upstream',disabled:!branches.remotes.length,title:command(upstream)},
      {id:pin,label:pin},{id:'Copy',label:'Copy'},{id:'Rename',label:'Rename',title:command({type:'rename',name,newName:'<new-branch>'})},deleteItem,
    ];
    const rowForMenu=remote?null:{key};
    setMenuRow(rowForMenu);
    const choice=await showContextMenu(event,entries.map(entry=>({...entry,disabled:busy||entry.disabled})),fullName(branch));
    if(mounted.current && rowForMenu)setMenuRow(current=>current===rowForMenu?null:current);
    if(!mounted.current||running.current)return;
    switch(choice){
      case 'Open':if(tree)void openTree(name,tree.path,'openInFiles');break;
      case 'Switch':activate(branch);break;
      case 'Checkout':openDialog(source);break;
      case 'Worktree':onWorktree(branch);break;
      case 'Merge':case 'Rebase':
        if(!remote)onIntegration({type:choice==='Merge'?'merge':'rebase',target:name,startPoint:branch.startPoint});
        break;
      case 'Pull':onIntegration({type:'pull'});break;
      case 'Push':onPush();break;
      case 'Upstream':openDialog(upstream);break;
      case 'Pin':case 'Unpin':void execute({type:'pin',name,pinned:choice==='Pin'});break;
      case 'Copy':
        try{if(!await window.revu.copyText(fullName(branch)))throw new Error('Could not copy the branch name.');}
        catch(issue){notify('error',gitErrorText(issue));}
        break;
      case 'Rename':openDialog({type:'rename',name,newName:name});break;
      case 'Delete':openDialog(deletion);break;
    }
  }
  function row(branch:Branch,label:string,area:string,depth:number){
    const full=fullName(branch),key=area+':'+full;
    const local='remote' in branch?null:branch;
    const current=local?.name===branches.current;
    return <button key={key} type="button" data-branch={full} data-panel-anchor
      className={'git-branch-row'+(selectedRemote===key || menuRow?.key===key?' selected':'')} title={full}
      aria-label={full} aria-current={current||undefined} onClick={()=>setSelectedRemote(local?'':key)} onDoubleClick={()=>activate(branch)}
      onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();activate(branch);}}}
      onContextMenu={event=>void openMenu(event,branch,key)}>
      <span className="git-branch-label" style={{paddingLeft:8+depth*13}}>
        <span className="git-branch-marker" title={local?.worktree?.path}>
          {current ? <Icon name="gitCurrent" size={6}/> : local?.worktree && <Icon name="gitLeaf" size={9}/>}
        </span>
        <span className="git-branch-name">{label}</span>
      </span>
      {local&&<>
        <span className="git-branch-count" aria-label={'Pull '+(local.behind??'-')}><Icon name="gitPullNum" size={11}/>{local.behind??'-'}</span>
        <span className="git-branch-count" aria-label={'Push '+(local.ahead??'-')}><Icon name="gitPushNum" size={11}/>{local.ahead??'-'}</span>
      </>}
    </button>;
  }
  function foldButton(label:string,key:string,depth:number,icon?:'gitLocalBranch'|'gitPinBranch'|'gitOriginBranch'){
    return <button type="button" className={'git-branch-fold'+(icon?' git-branch-heading':'')} aria-expanded={!folded.has(key)}
      style={{paddingLeft:8+depth*13}} onClick={()=>toggle(key)}>
      <Icon name="down" size={11}/>{icon&&<Icon name={icon} size={15}/>}<span className="git-branch-name">{label}</span>
    </button>;
  }
  function renderNodes(nodes:Map<string,TreeNode>,area:string,depth:number):ReactNode{
    const sorted=[...nodes.values()].sort((a,b)=>primaryRank(a)-primaryRank(b)||a.label.localeCompare(b.label));
    return sorted.map(node=>{
      if(node.branch)return row(node.branch,node.label,area,depth);
      const key=area+'\0'+node.path;
      return <Fragment key={key}>{foldButton(node.label,key,depth)}
        {!folded.has(key)&&renderNodes(node.children,area,depth+1)}</Fragment>;
    });
  }
  return <nav className="git-branch-pane" aria-label="Branches" data-panel-scroll>
    <section aria-label="Local">{foldButton('Local','local',0,'gitLocalBranch')}
      {!folded.has('local')&&<>
        {branches.detachedSha&&<div className="git-branch-row git-detached-head" aria-current="true"><span className="git-branch-marker"><Icon name="gitCurrent" size={6}/></span>
          <span>Detached HEAD</span><code>{branches.detachedSha}</code></div>}
        {renderNodes(localTree,'local',1)}
      </>}
    </section>
    {pinned.length>0&&<section aria-label="Pinned">{foldButton('Pinned','pinned',0,'gitPinBranch')}
      {!folded.has('pinned')&&pinned.map(branch=>row(branch,branch.name,'pinned',1))}
    </section>}
    <section aria-label="Remotes">{foldButton('Remotes','remotes',0,'gitOriginBranch')}
      {!folded.has('remotes')&&remoteTrees.map(remote=>{
        const key='remote:'+remote.name;
        return <Fragment key={key}>{foldButton(remote.name,key,1)}{!folded.has(key)&&renderNodes(remote.tree,key,2)}</Fragment>;
      })}
    </section>
    {dialog&&<GitBranchDialog action={dialog} branches={branches} busy={busy} error={error} onChange={openDialog} onClose={()=>setDialog(null)}
      onExecute={action=>void execute(action,true)}/>}
    {openTarget&&<GitDialog title="Open Worktree" busy={busy} onClose={()=>setOpenTarget(null)}>
      <div className="git-worktree-form git-worktree-open-fields">
        <div className="git-worktree-field"><span>Branch</span><code>{openTarget.name}</code></div>
        <div className="git-worktree-field"><span>Path</span><code>{openTarget.path}</code></div>
      </div>
      <footer><button className="agent-primary" disabled={busy} onClick={()=>void openTree(openTarget.name,openTarget.path,'confirm')}>Open</button></footer>
    </GitDialog>}
  </nav>;
}
