// Run with Electron. AgentChat and keyboard handling are real; the Pi RPC client uses an in-memory session.
const {app,BrowserWindow}=require('electron');
const assert=require('node:assert/strict');
const {mkdtempSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const createChatFixture=require('./citation-chat-fixture.cjs');
app.setPath('userData',mkdtempSync(join(tmpdir(),'revu-chat-branches-')));

function configureAgent(agent){
  const ok=value=>({ok:true,value});
  let leafId='answer1',status='idle',listener;
  const entries=[];
  function add(id,parentId,type,fields){
    entries.push({id,parentId,type,timestamp:new Date(1000+entries.length).toISOString(),...fields});
  }
  const msg=(id,parentId,role,content,fields={})=>add(id,parentId,'message',{message:{role,content,timestamp:1000+entries.length,...fields}});
  msg('intro',null,'user','Original question');
  msg('shared','intro','assistant','Shared answer',{stopReason:'stop'});
  msg('user1','shared','user','First continuation');
  msg('answer1','user1','assistant','First answer',{stopReason:'stop'});
  const userText='Second question @"saved.ts"#L3';
  if(!window.fixtureMessages.singleBranch){
    add('cite2','shared','custom_message',{customType:'cite',display:false,content:[{type:'text',text:'Original snapshot'}],
      details:{deliveryId:'d2',selections:[{path:'saved.ts',language:'typescript',offset:userText.indexOf('@'),contentIndex:0,
        startLine:3,endLine:3,startColumn:1,endColumn:18}]}});
    msg('user2','cite2','user',userText,{revuDeliveryId:'d2'});
    msg('user3','shared','user','Third question');
    msg('user4','shared','user','Fourth question');
    msg('answer4','user4','assistant','Fourth answer',{stopReason:'stop'});
  }
  const byId=new Map(entries.map(e=>[e.id,e]));
  const tree=()=>{const nodes=new Map(entries.map(entry=>[entry.id,{entry,children:[]}]));
    const roots=[];for(const entry of entries)(nodes.get(entry.parentId)?.children??roots).push(nodes.get(entry.id));
    return {tree:roots,leafId};};
  const snapshot=()=>{const messages=[];for(let e=byId.get(leafId);e;e=byId.get(e.parentId))if(e.message)messages.unshift(e.message);
    return {projectId:'Test1',sessionId:'first',cwd:'D:/work/Test1',name:'Branches',status,thinkingLevel:'medium',availableThinkingLevels:[],messages};};
  const model={navigations:[],sent:[],aborted:[],entryReads:0,userText,
    get leaf(){return leafId;},
    setStatus(next){status=next;listener?.({type:'status',projectId:'Test1',sessionId:'first',payload:status});}};
  window.branchFixture=model;
  model.escapeAction='tree';model.treeFilter='user-only';
  model.changeAction=value=>{model.escapeAction=value;listener?.({type:'pi-settings-changed',projectId:'',sessionId:'',payload:{key:'doubleEscapeAction'}});};
  agent.getPiChatSettings=async()=>ok({doubleEscapeAction:model.escapeAction,treeFilterMode:model.treeFilter});
  agent.onEvent=callback=>{listener=callback;return ()=>{if(listener===callback)listener=undefined;};};
  agent.getRuntimeCwd=async()=>ok('D:/work/Test1');
  agent.listSessions=async projectId=>ok({groups:[],sessions:projectId==='Test1'?[{id:'first',projectId,cwd:'D:/work/Test1',
    scope:'current',name:'Branches',hasName:true,modifiedAt:1000,historyAt:1000,createdAt:1000,runCount:2,
    firstMessage:'Original question',status,hasSessionFile:true}]:[]});
  agent.openSession=agent.getSessionSnapshot=async()=>ok(snapshot());
  agent.getSessionTree=async()=>ok(tree());
  agent.getEntries=async()=>{model.entryReads++;return ok({entries,leafId});};
  agent.navigateSessionTree=async(_project,_session,id,summarize,instructions,quick)=>{
    model.navigations.push({id,summarize,quick});const e=byId.get(id);
    if(!e||quick&&status!=='idle')throw new Error('Unexpected branch navigation');
    // Pi navigates to a user entry's parent so that the unsent text can be edited.
    const user=e.message?.role==='user';leafId=user?e.parentId:id;
    return ok({...tree(),snapshot:snapshot(),...(quick?{entries:{entries,leafId}}:{}),
      editorText:user?e.message.content:undefined,cancelled:false});
  };
  for(const key of ['steer','followUp','bash'])agent[key]=async(...args)=>{model.sent.push([key,...args]);return ok();};
  agent.prompt=async(project,session,text)=>{
    model.sent.push(['prompt',project,session,text]);
    if(model.rejectSend)return {ok:false,error:'Test prompt rejected'};
    msg('edited',leafId,'user',text);byId.set('edited',entries.at(-1));
    msg('reply','edited','assistant','New answer',{stopReason:'stop'});byId.set('reply',entries.at(-1));
    leafId='reply';
    return ok();
  };
  agent.stop=async(...args)=>{model.aborted.push(args);return ok();};
}

async function check(win){
  const web=win.webContents,errors=[];
  web.on('console-message',event=>{if(event.level==='error')errors.push(event.message);});
  const load=createChatFixture(win);
  await load(true,{singleBranch:false},configureAgent);
  const run=(fn,...args)=>web.executeJavaScript('('+fn+')(...'+JSON.stringify(args)+')',true);
  const css=(selector,prop)=>run((s,p)=>document.querySelector(s)?.[p],selector,prop);
  async function until(check,name){
    const deadline=Date.now()+7000;
    do{if(await check())return;await delay(25);}while(Date.now()<deadline);
    throw new Error('Timed out waiting for '+name);
  }
  const rail='.agent-run-branch-number',tree='[role="dialog"][aria-label="Session Tree"]',edit='.citation-composer';
  const active=n=>until(async()=>(await css(rail,'textContent'))?.trim()===String(n),'rail branch '+n);
  const click=async selector=>{assert.ok(await css(selector,'isConnected'),'Missing '+selector);await run(s=>document.querySelector(s).click(),selector);};
  const key=async(direction,control=true)=>{
    await run(s=>document.querySelector(s).focus(),edit);
    const modifiers=control?['control']:[];
    web.sendInputEvent({type:'keyDown',keyCode:direction,modifiers});
    web.sendInputEvent({type:'keyUp',keyCode:direction,modifiers});
    // Flush React state and IPC callbacks before asserting that a shortcut had no effect.
    await run(()=>new Promise(resolve=>setTimeout(resolve,40)));
  };
  const open=async()=>{await click('[aria-label="Open session tree"]');await until(()=>css(tree+' [aria-label="Branch 1"]','isConnected'),'tree branch selector');};
  const close=async()=>{await click(tree+' [aria-label="Close"]');await until(async()=>!await css(tree,'isConnected'),'tree closed');};
  const select=async n=>{await click(tree+' [aria-label="Branch '+n+'"]');await active(n);
    assert.equal(await css(tree+' [aria-label="Branch '+n+'"]','ariaPressed'),'true');};
  const navCount=()=>run(()=>branchFixture.navigations.length);
  const rawDraft=()=>run(s=>{const el=document.querySelector(s).cloneNode(true);
    for(const ref of el.querySelectorAll('[data-raw]'))ref.replaceWith(ref.dataset.raw);return el.textContent;},edit);
  const draftIs=text=>until(async()=>await rawDraft()===text,'composer text '+JSON.stringify(text));
  const transfer=async(cut=false)=>run((s,cut)=>{
    const el=document.querySelector(s),range=document.createRange();el.focus();range.selectNodeContents(el);
    const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
    const data=new DataTransfer();el.dispatchEvent(new ClipboardEvent(cut?'cut':'copy',{clipboardData:data,bubbles:true,cancelable:true}));
    selection.collapseToEnd();
    return {text:data.getData('text/plain'),items:JSON.parse(data.getData('application/x-revu-citations+json')||'{}').items??[]};
  },edit,cut);
  const paste=(text,items=[])=>run((s,text,items)=>{
    const input=document.querySelector(s);input.focus();const data=new DataTransfer();data.setData('text/plain',text);
    if(items.length)data.setData('application/x-revu-citations+json',JSON.stringify({version:1,text,items,sourceRoot:'D:/work/Test1'}));
    input.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
  },edit,text,items);
  const replace=async text=>{await transfer(true);await web.insertText(text);await draftIs(text);};
  const editAction='.agent-user-meta [aria-label="Fork from this message"] + button[aria-label="Edit"][title="Edit"]';
  const summary='[role="dialog"][aria-label="Summarize branch"]';
  const returnButton='button'+rail;
  const checkedOut=async n=>{
    await active('—');
    await until(async()=>await css(returnButton,'title')===`Return to branch ${n} (Ctrl+←/→)`,'return to branch '+n);
  };
  const editLast=async(id,parentId,text,branch)=>{
    const before=await navCount();
    assert.ok(await run(s=>{
      const button=[...document.querySelectorAll(s)].at(-1);
      if(!button||button.disabled)return false;
      button.focus();button.click();return true;
    },editAction),'The last user message has an enabled Edit action immediately after Fork');
    await checkedOut(branch);await draftIs(text);
    assert.equal(await navCount(),before+1);
    assert.deepEqual(await run(()=>branchFixture.navigations.at(-1)),{id,summarize:false,quick:'edit'});
    assert.equal(await run(()=>branchFixture.leaf),parentId);
    assert.ok(!await css(summary,'isConnected')&&!await css(tree,'isConnected'));
    await until(()=>run(s=>document.activeElement===document.querySelector(s),edit),'Edit focuses the composer');
  };
  const checkout=async text=>{
    await open();
    await until(()=>run((s,text)=>{
      const target=[...document.querySelectorAll(s+' .session-tree-text')].find(row=>row.textContent===text);
      if(!target)return false;
      target.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));return true;
    },tree,text),'tree row '+text);
    await until(()=>css(summary,'isConnected'),'normal tree navigation prompt');
    await run(s=>[...document.querySelectorAll(s+' button')].find(el=>el.textContent==='No Summary').click(),summary);
    await until(async()=>!await css(tree,'isConnected'),'tree closed after checkout');
  };

  await active(1);
  assert.equal(await css('.agent-run-tree','offsetHeight'),25);
  assert.equal(await css(rail,'offsetHeight'),25,'Branch number matches the tree button height');
  const gaps=await run(()=>{
    const rects=Array.from(document.querySelector('.agent-user-meta').querySelectorAll('time,.app-icon'),el=>el.getBoundingClientRect());
    return rects.slice(1).map((rect,i)=>rect.left-rects[i].right);
  });
  assert.equal(gaps.length,3);
  assert.ok(Math.max(...gaps)-Math.min(...gaps)<=1,'Time, Copy, Fork and Edit have equal visual gaps');
  await key('Escape',false);assert.ok(!await css(tree,'isConnected'));
  await key('Escape',false);await until(()=>css(tree,'isConnected'),'double Esc opens tree');
  const filter=tree+' .session-tree-filters';
  assert.equal(await css(filter+' .active','textContent'),'User');
  await click(filter+' button:last-child');assert.equal(await css(filter+' .active','textContent'),'All');await close();
  await open();assert.equal(await css(filter+' .active','textContent'),'User');await close();
  await run(()=>branchFixture.changeAction('fork'));
  await key('Escape',false);await key('Escape',false);
  const fork='[role="dialog"][aria-label="Fork"]';
  await until(()=>css(fork,'isConnected'),'double Esc opens fork');await click(fork+' [aria-label="Close"]');
  await run(()=>{branchFixture.treeFilter='default';branchFixture.changeAction('none');});
  await key('Escape',false);await key('Escape',false);
  assert.ok(!await css(tree,'isConnected')&&!await css(fork,'isConnected'));
  assert.equal(await css(rail,'title'),'Ctrl+←/→ to switch branches');
  assert.ok(await run(s=>!document.querySelector(s).closest('button,[role="button"]'),rail));
  await click(rail);assert.equal(await css(tree,'isConnected'),undefined);
  const original='Investigate @"local.ts"#L2';
  const item={path:'local.ts',offset:original.indexOf('@'),text:'Unsent source',language:'typescript',startLine:2,endLine:2,startColumn:1,endColumn:14};
  await paste(original,[item]);await draftIs(original);
  await key('Left');assert.equal(await navCount(),0,'First branch does not wrap');

  await open();
  const readsBefore=await run(()=>branchFixture.entryReads);
  await select(2);await close();
  assert.equal(await run(()=>branchFixture.entryReads),readsBefore,'Quick navigation uses the entries in the response');
  const user2=await run(()=>branchFixture.userText);
  await draftIs(user2);
  assert.deepEqual((await transfer()).items.map(i=>[i.path,i.text]),[['saved.ts','Original snapshot']]);
  await replace('Edited second draft');
  await key('Right');await active(3);await draftIs('Third question');
  assert.equal(await run(()=>branchFixture.leaf),'shared','User tip navigated to its shared parent');
  await key('Right');await active(4);await draftIs('');
  const atEnd=await navCount();await key('Right');assert.equal(await navCount(),atEnd,'Last branch does not wrap');
  await key('Left');await active(3);await key('Left');await active(2);await draftIs('Edited second draft');
  await key('Left');await active(1);await draftIs(original);
  assert.deepEqual((await transfer()).items.map(i=>[i.path,i.offset,i.text]),[['local.ts',original.indexOf('@'),'Unsent source']]);
  assert.ok(await run(()=>branchFixture.navigations.every(n=>n.quick==='branch'&&n.summarize===false)));

  await editLast('user1','shared','First continuation',1);
  assert.equal(await css(returnButton,'offsetHeight'),25,'Return button matches the tree button height');
  await replace('Revised first continuation');
  await click(returnButton);await active(1);await draftIs(original);
  assert.equal(await run(()=>branchFixture.leaf),'answer1');
  assert.deepEqual((await transfer()).items.map(i=>[i.path,i.offset,i.text]),[['local.ts',original.indexOf('@'),'Unsent source']]);
  await editLast('user1','shared','Revised first continuation',1);
  await editLast('intro',null,'Original question',1);
  await key('Left');await active(1);await draftIs(original);
  assert.equal(await run(()=>branchFixture.leaf),'answer1','Consecutive checkouts keep the last real branch');

  for(const [value,selector] of [['@','.chat-path-browser'],['/','.agent-command-menu']]){
    await replace(value);await until(()=>css(selector,'isConnected'),value+' candidates');
    const before=await navCount();await key('Right');assert.equal(await navCount(),before,value+' candidates own the shortcut');
    await key('Escape',false);
    await until(async()=>!await css(selector,'isConnected'),'candidates closed');
  }
  await transfer(true);
  const opacity=()=>run(s=>Number(getComputedStyle(document.querySelector(s)).opacity),rail);
  assert.deepEqual(await run(s=>{
    const style=getComputedStyle(document.querySelector(s));
    return [style.fontFamily.split(',')[0],style.fontSize,style.fontWeight];
  },rail),['Bahnschrift','11px','400'],'trace branch number uses Bahnschrift at 11px with regular weight');
  const idleOpacity=await opacity();
  await run(()=>branchFixture.setStatus('running'));
  await until(()=>css(rail,'ariaDisabled').then(value=>value==='true'),'rail disabled while running');
  assert.equal(await css(rail,'title'),'Branch switching unavailable');
  assert.equal(await css(editAction,'disabled'),true,'Editing cannot interrupt a running response');
  assert.ok(await opacity()<idleOpacity,'Busy state visibly dims the branch number');
  await open();
  assert.equal(await css(tree+' [aria-label="Branch 2"]','disabled'),true);
  await click(tree+' [aria-label="Branch 2"]');await close();
  const busy=await navCount();await key('Right');assert.equal(await navCount(),busy);
  assert.deepEqual(await run(()=>branchFixture.aborted),[]);
  await key('Escape',false);await key('Escape',false);
  assert.equal(await run(()=>branchFixture.aborted.length),1,'running double Esc stops even when the idle action is none');
  await run(()=>branchFixture.setStatus('idle'));

  await checkout('assistant: Shared answer');await checkedOut(1);
  await run(()=>branchFixture.setStatus('running'));
  await until(()=>css(returnButton,'disabled'),'busy shared branch point');
  assert.equal(await css(rail,'title'),'Branch switching unavailable','busy state takes priority at a shared branch point');
  const paused=await navCount();await click(returnButton);await key('Right');assert.equal(await navCount(),paused);
  await run(()=>branchFixture.setStatus('idle'));
  await checkedOut(1);
  assert.equal(await run(()=>branchFixture.navigations.at(-1).id),'shared');
  await key('Right');await active(1);
  assert.equal(await run(()=>branchFixture.leaf),'answer1','Ctrl+Right returns instead of selecting the adjacent branch');
  await checkout('assistant: Fourth answer');await active(4);
  assert.equal(await css(returnButton,'isConnected'),undefined,'A direct checkout at a tip switches branches');
  await checkout('user: First continuation');await checkedOut(4);await draftIs('Revised first continuation');
  await key('Left');await active(4);assert.equal(await run(()=>branchFixture.leaf),'answer4');
  await checkout('user: Third question');await active(3);await draftIs('Third question');
  assert.equal(await run(()=>branchFixture.leaf),'shared','A user tip remains a numbered branch despite landing on its parent');
  await checkout('user: Original question');await checkedOut(3);
  await open();await select(3);await close();await active(3);
  await replace('Draft before reopening');
  await click('.agent-session-tab.active .agent-session-tab-close');
  await until(async()=>!await css(rail,'isConnected'),'new chat has no branch number');
  await click('.agent-project-trigger');
  await until(()=>css('.session-select','isConnected'),'session catalog');
  await click('.session-select');await active(3);await draftIs('Draft before reopening');
  await key('Left');await active(2);await draftIs('Edited second draft');
  assert.deepEqual(await run(()=>branchFixture.sent),[],'Branch navigation never sends the composer');

  await load(true,{singleBranch:true},configureAgent);
  await until(()=>css(editAction+':enabled','isConnected'),'single branch loaded');
  assert.equal(await css(rail,'isConnected'),undefined);
  await paste('Single branch draft');await draftIs('Single branch draft');
  await run(s=>{const input=document.querySelector(s);input.focus();getSelection().collapse(input.firstChild,4);},edit);
  await editLast('user1','shared','First continuation',1);
  assert.equal(await run(()=>getSelection().anchorOffset),'First continuation'.length);
  await key('Right');await draftIs('Single branch draft');
  assert.equal(await run(()=>getSelection().anchorOffset),4,'Return restores the previous caret');
  assert.equal(await run(()=>branchFixture.leaf),'answer1');
  assert.equal(await css(rail,'isConnected'),undefined,'Single-branch return hides the branch indicator again');
  assert.deepEqual(await run(()=>branchFixture.sent),[]);
  await editLast('user1','shared','First continuation',1);
  await replace('Submit this revision');
  await run(()=>{branchFixture.rejectSend=true;});
  await key('Enter',false);await draftIs('Submit this revision');await checkedOut(1);
  assert.deepEqual(errors.splice(0),['Test prompt rejected']);
  await run(()=>{branchFixture.rejectSend=false;});
  await key('Enter',false);await active(2);await draftIs('');
  assert.equal(await css(returnButton,'isConnected'),undefined,'Accepted edits leave checkout');
  assert.equal(await run(()=>branchFixture.sent.at(-1)[3]),'Submit this revision');
  await key('Left');await active(1);await draftIs('Single branch draft');
  await editLast('user1','shared','First continuation',1);
  assert.deepEqual(errors,[]);
}

app.whenReady().then(async()=>{
  const win=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false}});
  try{await check(win);console.log('Chat branch navigation checks passed.');}
  finally{win.destroy();}
}).then(()=>app.exit(0)).catch(error=>{console.error(error);app.exit(1);});
