// Run with Electron after npm run build. Use a fresh profile and a local session fixture.
const {app,BrowserWindow,dialog,ipcMain,screen}=require('electron');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {mkdirSync,mkdtempSync,writeFileSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join,resolve}=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');

const checkStartup=process.argv.includes('--startup');
const checkChatPath=process.argv.includes('--workspace-path');
const checkChatNavigation=process.argv.includes('--chat-navigation');
const checkBranchNavigation=process.argv.includes('--branch-navigation');
const checkChunkNavigation=process.argv.includes('--chunk-navigation');
const checkLongLines=process.argv.includes('--chunk-long-lines');
const profile=mkdtempSync(join(tmpdir(),'revu-panels-'));
const project=join(profile,'project');
mkdirSync(project);
execFileSync('git',['init','-q'],{cwd:project,windowsHide:true});
writeFileSync(join(project,'sample.txt'),'First line\nSecond line\n');
if(checkChunkNavigation){
  const fixture=version=>Array.from({length:16},(_,i)=>version+' '+i+'\n'+'context\n'.repeat(8)).join('');
  writeFileSync(join(project,'review.txt'),fixture('before'));
  execFileSync('git',['add','--','review.txt'],{cwd:project,windowsHide:true});
  writeFileSync(join(project,'review.txt'),fixture('after'));
}
if(checkLongLines){
  for(const name of ['long.txt','long.md']){
    writeFileSync(join(project,name),'old '+ '0123456789'.repeat(80)+'\nend\n');
    execFileSync('git',['add','--',name],{cwd:project,windowsHide:true});
    writeFileSync(join(project,name),'new\nend\n');
  }
}
if(checkChatNavigation)writeFileSync(join(project,'another.txt'),'Navigation fixture\n');
const otherProject=join(profile,'project-c'),closedProject=join(profile,'project-a');
if(checkStartup){
  mkdirSync(otherProject);mkdirSync(closedProject);
  mkdirSync(join(project,'folder'));
  writeFileSync(join(project,'folder','nested.txt'),'Review width fixture');
}
writeFileSync(join(profile,'open-folders.json'),JSON.stringify(checkStartup?[otherProject,project]:[project]));
app.setPath('userData',profile);
app.setAppPath(resolve(__dirname,'..'));
let sessionOpens=0;
const historyReads=[];
let projectId;
let lastSearch;
const now=Date.now();
const fixtures=[
  {id:'panel-session',name:'Window test',status:checkBranchNavigation?'idle':'running',historyAt:now,modifiedAt:now},
  {id:'older-session',name:'Earlier discussion',status:'idle',historyAt:now-3*86400000,modifiedAt:now+1000},
  {id:'unused-draft',name:'Unsent draft',status:'idle',historyAt:null,modifiedAt:now+2000},
];
const summaries=id=>fixtures.map(session=>({...session,projectId:id,cwd:project,scope:'current',
  hasName:true,createdAt:now-5*86400000,firstMessage:session.historyAt?session.name:'',runCount:session.historyAt?1:0}));
const branchEntries=['question','first','second'].map((id,i)=>({id,parentId:i?'question':null,type:'message',
  timestamp:new Date(now+i).toISOString(),message:{role:i?'assistant':'user',content:id,timestamp:now+i}}));
let branchLeaf='first',branchRequests=0;
const branchSnapshot=id=>({projectId:id,sessionId:'panel-session',name:'Window test',status:'idle',cwd:project,
  thinkingLevel:'medium',availableThinkingLevels:[],messages:branchEntries.filter(e=>!e.parentId||e.id===branchLeaf).map(e=>e.message)});
const registerHandler=ipcMain.handle.bind(ipcMain);
ipcMain.handle=(channel,handler)=>registerHandler(channel,(event,...args)=>{
  if(channel!=='revu:agent')return handler(event,...args);
  const request=args[0];
  let value=[];
  switch(request.action){
    case 'getRuntimeCwd': value=project; break;
    case 'readSessionHistory': historyReads.push(request.projectId);value=null;break;
    case 'latestSession': value={id:'panel-session',ready:true}; break;
    case 'openSession':
    case 'getSessionSnapshot':{
      if(request.action==='openSession')sessionOpens++;
      projectId=request.projectId;
      const session=fixtures.find(item=>item.id===request.sessionId);
      if(checkBranchNavigation){value=branchSnapshot(projectId);break;}
      value={projectId,sessionId:session.id,name:session.name,status:session.status,cwd:project,
        thinkingLevel:'medium',availableThinkingLevels:[],messages:checkChatNavigation?require('./check-chat-navigation.cjs').messages():
          Array.from({length:30},(_,i)=>({role:'user',content:'Sample prompt '+i,timestamp:i+1}))};
      break;
    }
    case 'getEntries': value=checkBranchNavigation?{entries:branchEntries,leafId:branchLeaf}:{entries:[],leafId:null}; break;
    case 'navigateSessionTree':{
      if(!checkBranchNavigation)break;
      assert.equal(request.quick,'branch');
      assert.ok(branchEntries.slice(1).some(entry=>entry.id===request.entryId));branchLeaf=request.entryId;branchRequests++;
      value={snapshot:branchSnapshot(request.projectId),cancelled:false,entries:{entries:branchEntries,leafId:branchLeaf},leafId:branchLeaf,
        tree:[{entry:branchEntries[0],children:branchEntries.slice(1).map(entry=>({entry,children:[]}))}]};break;
    }
    case 'listSessions': value={groups:[],sessions:summaries(request.projectId)}; break;
    case 'searchSessions':{
      lastSearch=request;
      const match=summaries(request.projectId)[1];
      value=[{...match,matchSnippet:'scrollTop in the editor'},{...match,id:'foreign-session',projectId:'other',name:'Another project'}];
      break;
    }
  }
  return {ok:true,value};
});
const evaluate=(win,code)=>win.webContents.executeJavaScript('(()=>{'+code+'})()',true);
async function until(check,description){
  const deadline=Date.now()+10000;
  while(Date.now()<deadline){if(await check())return;await delay(35);}
  throw new Error('Timed out waiting for '+description);
}
const has=(win,selector)=>evaluate(win,'return !!document.querySelector('+JSON.stringify(selector)+');');
const click=(win,selector)=>evaluate(win,'document.querySelector('+JSON.stringify(selector)+').click();');
async function mouseClick(win,selector){
  const point=await evaluate(win,'const button=document.querySelector('+JSON.stringify(selector)+');const r=button.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};');
  win.webContents.sendInputEvent({type:'mouseMove',...point});
  win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});
  win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});
}
const label=name=>'[aria-label="'+name+'"]';
const byTitle=title=>'[title="'+title+'"]';
const panelWindow=name=>BrowserWindow.getAllWindows().find(win=>win.getTitle()===name+' · Revu');
const textOf=(win,selector)=>evaluate(win,'return document.querySelector('+JSON.stringify(selector)+')?.textContent;');
const dockAll='button'+label('Merge all windows');
const editorInput='.monaco-editor .native-edit-context,.monaco-editor textarea.inputarea';
function pressChatShortcut(win){
  for(const type of ['keyDown','keyUp'])win.webContents.sendInputEvent({type,keyCode:'I',modifiers:['control','alt']});
}

async function checkWorkspacePath(win){
  const selector='.agent-project-path';
  assert.equal(await evaluate(win,"return document.querySelector('.agent-project-path').title;"),project);
  for(const [width,expected] of [[90,'project'],[600,project]]){
    await evaluate(win,`document.querySelector('.agent-workspace-meta').style.flex='0 0 ${width}px';`);
    await until(()=>textOf(win,selector).then(text=>text===expected),'workspace path at '+width+'px');
  }
  await evaluate(win,"document.querySelector('.agent-workspace-meta').style.removeProperty('flex');");
}

async function checkComposerLayout(win,detached){
  const measure=()=>evaluate(win,`
    const rect=selector=>document.querySelector(selector).getBoundingClientRect();
    return {body:rect('.agent-chat-body').height,marker:rect('[aria-label="Go to run 15"]').top,
      tree:rect('.agent-run-tree').top,railRight:rect('.agent-run-rail').right,inputLeft:rect('.agent-composer').left};
  `);
  const initial=await measure();
  await click(win,label('Expand Input'));
  await until(async()=>(await measure()).body<initial.body-20,'expanded input reduces the message viewport');
  const expanded=await measure();
  if(detached){
    assert.ok(Math.abs(expanded.marker-initial.marker)<1,'detached run markers stay in place');
    assert.ok(Math.abs(expanded.tree-initial.tree)<1,'detached Session Tree stays in place');
    assert.ok(expanded.railRight<=expanded.inputLeft,'the expanded composer clears the navigation rail');
    await click(win,label('Go to run 15'));
    await until(()=>evaluate(win,`
      const body=document.querySelector('.agent-chat-body');
      const target=body.querySelectorAll('.agent-run')[14];
      return Math.abs(target.getBoundingClientRect().top-body.getBoundingClientRect().top-12)<2;
    `),'rail navigates to the requested message with the composer expanded');
  }else{
    assert.ok(expanded.marker<initial.marker-5,'docked run markers follow the message viewport');
  }
  await click(win,label('Collapse Input'));
  await until(async()=>Math.abs((await measure()).body-initial.body)<1,'original input height');
}

async function checkMenuBounds(win){
  const bounds=await evaluate(win,`
    const rect=selector=>document.querySelector(selector).getBoundingClientRect();
    const menu=rect('.agent-session-more-menu'),panel=rect('.agent-chat'),trigger=rect('.agent-session-more');
    const icon=document.querySelector('.agent-session-more .app-icon'),style=getComputedStyle(icon);
    return {width:menu.width,available:panel.width-24,leftMargin:menu.left-panel.left,rightMargin:panel.right-menu.right,
      anchor:menu.right-trigger.right,icon:[style.width,style.height,style.maskImage!=='none',style.backgroundColor===style.color]};
  `);
  assert.deepEqual(bounds.icon,['15px','15px',true,true]);
  const expectedWidth=bounds.available<=480?bounds.available:Math.min(640,480+(bounds.available-480)*0.15);
  assert.ok(Math.abs(bounds.width-expectedWidth)<1,'Open Chats fits the panel: '+JSON.stringify(bounds));
  assert.ok(bounds.leftMargin>=11&&bounds.rightMargin>=11,'Open Chats respects panel margins: '+JSON.stringify(bounds));
  assert.ok(Math.abs(bounds.anchor)<1||Math.abs(bounds.leftMargin-12)<1,'Open Chats aligns with its button or the panel inset');
}

async function checkSearchFocus(win,selector,color){
  win.focus();
  await until(()=>evaluate(win,'return document.hasFocus();'),'search window focus');
  const style=await evaluate(win,`
    const field=document.querySelector(${JSON.stringify(selector)});
    const initialWidth=getComputedStyle(field).borderTopWidth;
    field.focus();
    const style=getComputedStyle(field);
    return [document.activeElement===field,style.borderTopColor,style.borderTopWidth===initialWidth,style.outlineStyle];
  `);
  assert.deepEqual(style,[true,color,true,'none']);
}

async function scrollbarThumb(win,selector){
  // Keep the pointer in the header, outside the scrollable panel and Open Chats menu.
  win.webContents.sendInputEvent({type:'mouseMove',x:20,y:15});
  return evaluate(win,`
    return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{
      resolve(getComputedStyle(document.querySelector(${JSON.stringify(selector)}),'::-webkit-scrollbar-thumb').backgroundColor);
    })));
  `);
}

const reviewLists=['.review-file-list','.review-detail'];
async function checkPaneScrollbars(win,selectors,expected){
  for(const selector of selectors){
    assert.equal(await scrollbarThumb(win,selector),expected,selector);
    const clearOfHandle=await evaluate(win,`
      const list=document.querySelector(${JSON.stringify(selector)});
      const handle=list.closest('.explorer,.review-chunk-pane').querySelector(':scope > .resize-handle');
      return !handle||list.getBoundingClientRect().right<=handle.getBoundingClientRect().left+0.1;
    `);
    assert.ok(clearOfHandle,selector+' scrollbar clears the pane resize handle');
  }
}

async function checkSessionSidebar(chat){
  const side='.chat-session-sidebar',toggle=label('Toggle sessions sidebar');
  const names=()=>evaluate(chat,"return [...document.querySelectorAll('.chat-history-name')].map(row=>row.textContent);");
  const activeTab=()=>textOf(chat,'.agent-session-tab.active');
  const row=name=>'.chat-history-select'+byTitle(name);
  // Keep the breakpoint measurable even on smaller test displays.
  const zoom=Math.min(1,(screen.getDisplayMatching(chat.getBounds()).workArea.width-40)/1450);
  chat.webContents.setZoomFactor(zoom);
  const resize=async width=>{
    chat.setContentSize(Math.round(width*zoom),chat.getContentSize()[1]);
    await until(()=>evaluate(chat,'return Math.abs(window.innerWidth-'+width+')<5;'),'Chat width '+width);
  };
  await resize(1080);
  await until(async()=>!await has(chat,side),'compact Chat');
  await resize(1200);
  await until(()=>has(chat,row('Earlier discussion')),'current project history in wide Chat');
  const sidebarWidth=()=>evaluate(chat,"return Math.round(document.querySelector('.chat-session-sidebar').getBoundingClientRect().width);");
  assert.equal(await sidebarWidth(),264);
  const leftInsets=await evaluate(chat,`
    const sidebar=document.querySelector('.chat-session-sidebar');
    return ['h2','.session-search input','.chat-session-group h3'].map(selector=>
      Math.round(sidebar.querySelector(selector).getBoundingClientRect().left-sidebar.getBoundingClientRect().left));
  `);
  assert.deepEqual(leftInsets,[20,20,20]);
  assert.deepEqual(await names(),['Window test','Earlier discussion'],'use input time and exclude unsent drafts');
  await click(chat,toggle);
  await until(async()=>!await has(chat,side),'manual collapse');
  await resize(1080);
  await resize(1200);
  await until(()=>has(chat,toggle+'[aria-expanded="false"]'),'manual collapse survives resize');
  await click(chat,toggle);
  await resize(1080);
  await until(async()=>!await has(chat,side),'automatic collapse');
  await resize(1440);
  await until(()=>has(chat,row('Window test')),'automatic expansion');
  assert.equal(await sidebarWidth(),280);
  const columnWidths=await evaluate(chat,`
    const rect=selector=>document.querySelector(selector).getBoundingClientRect();
    const message=rect('.agent-run'),composer=rect('.agent-composer');
    return [Math.round(message.width),Math.round(composer.width),Math.round(message.left-composer.left)];
  `);
  assert.deepEqual(columnWidths,[840,840,0]);

  await evaluate(chat,"const trigger=document.querySelector('.agent-session-more');trigger.focus();trigger.click();");
  await until(()=>has(chat,'.agent-session-more-menu'),'wide Open Chats menu');
  await checkMenuBounds(chat);
  await click(chat,'.agent-session-more');
  const input=side+' input[aria-label="Search conversations"]';
  await checkSearchFocus(chat,input,'rgb(222, 222, 222)');
  await chat.webContents.insertText('scrollTop');
  await until(()=>textOf(chat,'.chat-history-snippet').then(text=>text==='scrollTop in the editor'),'body search result');
  assert.deepEqual([lastSearch.projectId,lastSearch.scope,lastSearch.query],[projectId,'current','scrollTop']);
  assert.deepEqual(await names(),['Earlier discussion']);
  await evaluate(chat,"const field=document.querySelector('.chat-session-sidebar input');field.select();document.execCommand('delete');");
  await until(()=>has(chat,row('Window test')),'cleared history search');
  const before=sessionOpens;
  await click(chat,row('Window test'));
  assert.equal(sessionOpens,before);
  await click(chat,row('Earlier discussion'));
  await until(()=>activeTab().then(name=>name?.includes('Earlier discussion')),'open session from history');
  await click(chat,row('Window test'));
  await until(()=>activeTab().then(name=>name?.includes('Window test')),'switch to existing tab');
  assert.equal(await evaluate(chat,"return document.querySelectorAll('.agent-session-tab [role=tab]').length;"),2);
  await click(chat,label('Close Earlier discussion'));
  await until(async()=>!await has(chat,'.agent-session-tab '+byTitle('Earlier discussion')),'closed history tab');
  assert.equal(await has(chat,row('Earlier discussion')),true);
}

async function checkStartupInteractions(main){
  await until(()=>has(main,'.project-tab'),'test project');
  // With no readable history file, startup selects the session but defers its live RPC until Chat opens.
  await until(()=>historyReads.length===1,'background history lookup before opening Chat');
  assert.equal(sessionOpens,0);
  const chatRoots=[closedProject,project].map(root=>process.platform==='win32'?root.split(require('node:path').sep).join('/').toLowerCase():root);
  await evaluate(main,"localStorage.setItem('revu-recent-chat-projects',"+JSON.stringify(JSON.stringify(chatRoots))+");localStorage.setItem('revu-file-open-mode','preview');");
  main.webContents.reload();
  await until(()=>historyReads.length===2,'background history lookup after reload');
  const restoredProject=historyReads[1];
  dialog.showOpenDialog=async()=>({canceled:false,filePaths:[closedProject]});
  await click(main,label('Open folder'));
  await until(()=>textOf(main,'.project-tab.active').then(text=>text?.includes('project-a')),'reopen A before showing Chat');
  const ids=await evaluate(main,"return window.revu.invoke({action:'projects'}).then(r=>r.value);");
  assert.equal(restoredProject,ids.find(item=>item.root===project).id);
  assert.equal(sessionOpens,0);

  await click(main,byTitle('Settings'));
  await evaluate(main,"Array.from(document.querySelectorAll('.settings-categories button')).find(b=>b.textContent==='Activity Bar').click();");
  const placement=label('Chat placement');
  const chatButton=label('Chat')+byTitle('Chat (Ctrl+Alt+I)')+'[aria-keyshortcuts="Control+Alt+I"]';
  assert.equal(await has(main,placement+' button:last-child[aria-pressed="true"]'),true);
  await click(main,placement+' button:first-child');
  assert.equal(await has(main,'.activity-top > '+chatButton+':first-child'),true);
  await click(main,placement+' button:last-child');
  assert.equal(await has(main,'.activity-footer > '+chatButton),true);
  const saveIcon=await evaluate(main,`
    const button=document.querySelector('.window-save').getBoundingClientRect();
    const icon=document.querySelector('.window-save .app-icon').getBoundingClientRect();
    return [icon.width,icon.height,icon.left+icon.width/2-button.left-button.width/2,icon.top+icon.height/2-button.top-button.height/2];
  `);
  assert.deepEqual(saveIcon,[11,11,0,0]);
  await click(main,label('File'));
  await until(()=>has(main,'.tree-row[title="sample.txt"]'),'preview file');
  await click(main,'.tree-row[title="sample.txt"]');
  await until(()=>has(main,'.tab-select .preview-name'),'temporary tab');
  await click(main,label('File'));
  const doubleClick=()=>evaluate(main,"document.querySelector('.tab-select').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));");
  await doubleClick();
  assert.equal(await has(main,'.tab-select .preview-name'),false);
  assert.equal(await has(main,'.tree-scroll'),false);
  await doubleClick();
  assert.equal(await has(main,'.tree-scroll'),true);
  await doubleClick();
  assert.equal(await has(main,'.tree-scroll'),false);
  await until(()=>has(main,editorInput),'Monaco editor');
  await evaluate(main,'document.querySelector('+JSON.stringify(editorInput)+').focus()');
  pressChatShortcut(main);
  await until(()=>has(main,'.agent-chat.open .citation-composer:focus'),'Chat shortcut focuses input');
  await until(()=>textOf(main,'.agent-session-tab.active').then(text=>text?.includes('Window test')),'deferred session opens');
  assert.equal(projectId,restoredProject);
  assert.equal(sessionOpens,1);
  await evaluate(main,`
    for(const extra of [{repeat:true},{isComposing:true},{shiftKey:true},{altKey:false}]){
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'i',ctrlKey:true,altKey:true,bubbles:true,cancelable:true,...extra}));
    }
  `);
  assert.equal(await has(main,'.agent-chat.open .citation-composer:focus'),true);
  pressChatShortcut(main);
  await until(()=>has(main,'.monaco-editor:focus-within'),'Chat shortcut restores editor focus');
  assert.equal(await has(main,'.agent-chat.open'),false);
  await click(main,label('Chat'));
  await until(()=>textOf(main,'.agent-session-tab.active').then(text=>text?.includes('Window test')),'session');
  assert.equal(sessionOpens,1);
  await click(main,label('Review'));
  const name='.review-file-name[title="folder/nested.txt"]';
  await until(()=>has(main,name),'nested review path');
  const shown=()=>evaluate(main,"return document.querySelector("+JSON.stringify(name)+").innerText;");
  const width=value=>evaluate(main,"document.querySelector("+JSON.stringify(name)+").style.width="+JSON.stringify(value)+";");
  await width('44px');
  await until(()=>shown().then(text=>text==='nested.txt'),'filename at narrow width');
  await width('240px');
  await until(()=>shown().then(text=>text==='folder/nested.txt'),'relative path at full width');
  assert.equal((await textOf(main,'.agent-project-trigger')).trim(),'project');
}
async function checkReviewNavigation(main){
  const file='.review-file-name[title="review.txt"]';
  const active='.main .inline-review.active[data-chunk-id]';
  const navigate=direction=>evaluate(main,`
    const buttons=document.querySelectorAll('${active} .action-nav');
    [...buttons].find(button=>button.textContent==='${direction}').click();
  `);
  const checkSelection=async(win,index)=>{
    await until(()=>evaluate(main,`
      const zones=document.querySelectorAll('.main .inline-review[data-chunk-id]');
      return document.querySelectorAll('${active}').length===1&&zones[${index}]?.matches('${active}');
    `),'Editor highlights chunk '+index);
    const id=await evaluate(main,"return document.querySelector('"+active+"').dataset.chunkId;");
    await until(()=>evaluate(win,`
      const selected=document.querySelectorAll('.dashboard-chunk.active');
      if(selected.length!==1||selected[0].dataset.panelAnchor!==${JSON.stringify(id)})return false;
      const chunk=selected[0].getBoundingClientRect(),list=document.querySelector('.review-detail').getBoundingClientRect();
      return chunk.top>=list.top&&chunk.bottom<=list.bottom;
    `),'Review shows the selected chunk '+index);
  };
  await click(main,label('Review'));
  await until(()=>has(main,file),'multi-chunk file');
  await click(main,file);
  await until(async()=>await has(main,'.chunk-preview')&&await has(main,'.main .inline-review .action-nav'),'chunk controls');
  await click(main,'.chunk-preview');
  await checkSelection(main,0);
  await navigate('Prev');
  await checkSelection(main,15);
  await navigate('Next');
  await checkSelection(main,0);

  await click(main,'.review-file-name[title="sample.txt"]');
  await until(()=>has(main,'.tab.active .tab-select[title="project/sample.txt"]'),'second file in Editor');
  await click(main,'.tab-select[title="project/review.txt"]');
  await until(()=>has(main,active+' .action-nav'),'first file back in Editor');
  assert.equal(await has(main,'.review-file-row.active '+file),false);
  await navigate('Next');
  await checkSelection(main,1);
  assert.equal(await has(main,'.review-file-row.active '+file),true);

  await click(main,label('Review'));
  await until(async()=>!await has(main,'.review-dashboard'),'hidden Review');
  await navigate('Next');
  assert.equal(await has(main,'.review-dashboard'),false);
  await click(main,label('Review'));
  await checkSelection(main,2);
  await click(main,byTitle('Separate Review window'));
  await until(()=>panelWindow('Review')?.isVisible(),'detached Review');
  main.focus();
  await until(()=>main.isFocused(),'main window focus');
  await navigate('Prev');
  await checkSelection(panelWindow('Review'),1);
  assert.equal(main.isFocused(),true);
  assert.equal(await evaluate(main,"return !!document.activeElement.closest('.monaco-editor');"),true);
}

async function run(main){
  if(checkStartup){await checkStartupInteractions(main);return;}
  await until(()=>has(main,'.project-tab'),'test project');
  if(checkLongLines){
    await click(main,label('Review'));
    for(const name of ['long.txt','long.md']){
      const file='.review-file-name[title="'+name+'"]';
      await until(()=>has(main,file),name);await click(main,file);
      await until(()=>evaluate(main,`
        const pre=document.querySelector('.main .inline-review[monaco-visible-view-zone] .diff-before');
        if(!pre||!pre.textContent.startsWith('old '))return false;
        const zone=pre.closest('.inline-review'),line=parseFloat(getComputedStyle(pre).lineHeight);
        const viewport=pre.closest('.monaco-scrollable-element').clientWidth;
        if(${name==='long.md'})return pre.offsetHeight>line&&pre.scrollWidth<=pre.clientWidth&&
          pre.clientWidth<=viewport&&zone.clientHeight>=pre.offsetHeight+30;
        return pre.offsetHeight===line&&zone.clientWidth>viewport&&zone.clientWidth>=pre.scrollWidth;
      `),'complete old line in '+name);
    }
    return;
  }
  if(checkChunkNavigation){await checkReviewNavigation(main);return;}
  await click(main,label('Chat'));
  await until(()=>textOf(main,'.agent-session-tab.active').then(text=>text?.includes('Window test')),'session');
  if(checkBranchNavigation){
    const rail='.agent-run-branch-number';
    const branch=(win,n)=>textOf(win,rail).then(s=>s===String(n));
    const key=async(win,keyCode)=>{
      win.webContents.sendInputEvent({type:'keyDown',keyCode,modifiers:['control']});
      win.webContents.sendInputEvent({type:'keyUp',keyCode,modifiers:['control']});
      await evaluate(win,'return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));');
    };
    await until(()=>branch(main,1),'initial branch number');
    await click(main,'[title="Separate Chat window"]');
    await until(()=>panelWindow('Chat')?.isVisible(),'separate Chat window');
    const chat=panelWindow('Chat');chat.focus();
    await until(()=>branch(chat,1),'detached branch number');
    await evaluate(chat,"document.querySelector('.citation-composer').focus();");
    await key(chat,'Right');await until(()=>branch(chat,2),'next branch from detached Chat');
    assert.equal(await has(main,rail),false);

    main.focus();
    if(!await has(main,'.tree-row[title="sample.txt"]'))await click(main,'[aria-label="File"]');
    await until(()=>has(main,'.tree-row[title="sample.txt"]'),'file visible in main window');
    await click(main,'.tree-row[title="sample.txt"]');
    await until(()=>has(main,editorInput),'Monaco editor');
    await evaluate(main,'document.querySelector('+JSON.stringify(editorInput)+').focus()');
    await until(()=>evaluate(main,"return !!document.activeElement.closest('.monaco-editor');"),'focused main editor');
    await key(main,'Left');
    assert.equal(await branch(chat,2),true);
    assert.equal(branchRequests,1,'Main editor never requested a branch switch');
    pressChatShortcut(main);
    await until(()=>chat.isFocused(),'Chat shortcut activates separate window');
    await evaluate(chat,"document.querySelector('.citation-composer').focus();");
    await key(chat,'Left');await until(()=>branch(chat,1),'previous branch from detached Chat');
    assert.equal(branchRequests,2);
    return;
  }
  if(checkChatNavigation){
    const stream=delta=>main.webContents.send('revu:agent-event',{type:'event',projectId,sessionId:'panel-session',
      payload:{type:'message_update',assistantMessageEvent:{type:'text_delta',delta}}});
    await require('./check-chat-navigation.cjs').check({main,evaluate,until,has,click,panelWindow,stream});
    return;
  }
  if(checkChatPath){
    await checkWorkspacePath(main);
    await click(main,byTitle('Separate Chat window'));
    await until(()=>panelWindow('Chat')?.isVisible(),'detached Chat');
    const detached=panelWindow('Chat');
    await until(()=>has(detached,'.agent-project-path'),'path in detached Chat');
    await checkWorkspacePath(detached);
    detached.close();
    await until(()=>detached.isDestroyed(),'merged Chat');
    await checkWorkspacePath(main);
    return;
  }
  assert.equal(await scrollbarThumb(main,'.agent-chat-body'),'rgb(214, 214, 214)');
  const originalOpens=sessionOpens;
  const input='.citation-composer';
  await click(main,'.agent-project-trigger');
  await until(()=>has(main,'.session-dialog'),'Sessions dialog');
  assert.equal(await scrollbarThumb(main,'.session-groups'),'rgb(235, 235, 235)');
  await checkSearchFocus(main,'.session-dialog input[aria-label="Search conversations"]','rgb(0, 0, 0)');
  await click(main,'.session-dialog '+label('Close'));
  await evaluate(main,"const edit=document.querySelector('.citation-composer');edit.focus();document.execCommand('insertText',false,'unfinished draft');");
  await checkComposerLayout(main,false);
  await mouseClick(main,byTitle('Open Chats'));
  await until(()=>has(main,'.agent-session-more-menu'),'docked Open Chats menu');
  await checkMenuBounds(main);
  await mouseClick(main,byTitle('Open Chats'));
  const stream=delta=>main.webContents.send('revu:agent-event',{type:'event',projectId,sessionId:'panel-session',
    payload:{type:'message_update',assistantMessageEvent:{type:'text_delta',delta}}});
  stream('Before ');
  await until(()=>textOf(main,'.agent-chat-body').then(text=>text?.includes('Before')),'initial response');
  const scroll=win=>evaluate(win,"return document.querySelector('.agent-chat-body').scrollTop;");
  await evaluate(main,"document.querySelector('.agent-chat-body').scrollTop=116;");
  const initialScroll=await scroll(main);
  assert.ok(initialScroll>100);
  await click(main,byTitle('Separate Chat window'));
  await until(()=>panelWindow('Chat')?.isVisible(),'detached Chat');
  const chat=panelWindow('Chat');
  assert.equal(await has(main,'.agent-chat'),false);
  assert.equal(await textOf(chat,input),'unfinished draft');
  assert.ok(Math.abs(await scroll(chat)-initialScroll)<2,'preserve reading position on detach');
  await checkComposerLayout(chat,true);
  assert.equal(await has(chat,'.window-close'),true);
  assert.equal(await has(chat,byTitle('Merge Chat window')),false);
  assert.equal(await has(chat,byTitle('Separate Chat window')),false);
  assert.equal(await has(main,dockAll),true);
  assert.equal(await scrollbarThumb(chat,'.agent-chat-body'),'rgb(214, 214, 214)');
  await click(main,label('Review'));
  await until(()=>has(main,'.review-detail'),'docked Review lists');
  await checkPaneScrollbars(main,reviewLists,'rgb(235, 235, 235)');
  await click(main,byTitle('Use dark theme'));
  await until(()=>evaluate(chat,"return document.documentElement.dataset.theme==='dark'&&getComputedStyle(document.documentElement).colorScheme==='dark';"),'detached theme');
  assert.equal(await scrollbarThumb(chat,'.agent-chat-body'),'rgb(48, 48, 48)');
  stream('and after');
  await until(()=>textOf(chat,'.agent-chat-body').then(text=>text?.includes('Before and after')),'stream across detach');

  await mouseClick(chat,byTitle('Open Chats'));
  await until(()=>has(chat,'.agent-session-more-menu'),'Open Chats menu in its own window');
  await checkMenuBounds(chat);
  assert.equal(await scrollbarThumb(chat,'.agent-session-more-menu'),'rgb(48, 48, 48)');
  await mouseClick(chat,byTitle('Open Chats'));
  await click(main,byTitle('Split review panes'));
  await click(main,byTitle('Separate Review window'));
  await until(()=>panelWindow('Review')?.isVisible(),'detached Review');
  const review=panelWindow('Review');
  assert.equal(await has(review,'.window-close'),true);
  assert.equal(await has(review,byTitle('Merge Review window')),false);
  assert.equal(await has(review,byTitle('Separate Review window')),false);
  assert.equal(await has(review,byTitle('Merge review panes')),true);
  assert.equal(await has(review,'.review-chunk-pane'),true);
  assert.equal(await has(main,'.review-dashboard'),false);
  await until(()=>has(review,'.review-file-name'),'changed file');
  await checkPaneScrollbars(review,reviewLists,'rgb(48, 48, 48)');
  await click(review,'.review-file-name');
  await until(()=>textOf(main,'.breadcrumb').then(text=>text?.includes('sample.txt')),'background editor preview');
  assert.equal(review.isFocused(),true);
  await until(()=>has(review,'.chunk-preview'),'review chunk');
  await click(review,'.chunk-preview');
  await until(()=>main.isFocused(),'Go to code focus');

  await click(main,label('File'));
  await until(()=>has(main,'.open-editor-row'),'file reference source');
  await checkPaneScrollbars(main,['.tree-scroll'],'rgb(48, 48, 48)');
  await evaluate(main,"document.querySelector('.open-editor-row').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));");
  await until(()=>has(main,'[role=menuitem]'),'Cite action');
  await click(main,'[role=menuitem]');
  await until(()=>has(chat,'.citation-composer [data-raw]'),'citation in detached Chat');
  await until(()=>chat.isFocused(),'citation focus');
  const draft=await textOf(chat,input);
  assert.ok(draft.startsWith('unfinished draft'));
  chat.minimize();
  await until(()=>chat.isMinimized(),'minimized Chat');
  await click(main,label('Chat'));
  await until(()=>!chat.isMinimized()&&chat.isFocused(),'restored Chat');
  assert.equal(BrowserWindow.getAllWindows().length,3);

  await click(main,label('Settings'));
  assert.notEqual(await scrollbarThumb(main,'.settings-main'),'rgb(48, 48, 48)');
  await evaluate(main,"[...document.querySelectorAll('.settings-categories button')].find(button=>button.textContent==='Activity Bar').click();");
  const switchDock=()=>click(main,'[role="group"]'+label('Merge all windows')+' button[aria-pressed="false"]');
  await switchDock();
  assert.equal(await has(main,dockAll),false);
  await switchDock();
  const bounds=chat.getNormalBounds();
  chat.close();
  await until(()=>chat.isDestroyed(),'system close merged Chat');
  assert.equal(await textOf(main,input),draft);
  assert.equal(await has(main,'.settings-categories'),true);
  assert.equal(await has(main,dockAll),true);
  await click(main,byTitle('Separate Chat window'));
  await until(()=>panelWindow('Chat')?.isVisible(),'second Chat detach');
  assert.deepEqual(panelWindow('Chat').getNormalBounds(),bounds);
  await click(main,dockAll);
  await until(()=>BrowserWindow.getAllWindows().length===1,'merge all');
  assert.equal(await has(main,'.review-file-row.active'),true);
  assert.equal(await has(main,'.review-chunk-pane'),true);
  await checkPaneScrollbars(main,reviewLists,'rgb(48, 48, 48)');
  assert.equal(await has(main,dockAll),false);
  assert.equal(await textOf(main,input),draft);
  assert.equal(sessionOpens,originalOpens);
  stream(' merge');
  await until(()=>textOf(main,'.agent-chat-body').then(text=>text?.includes('Before and after merge')),'stream across merge');
  await click(main,byTitle('Separate Review window'));
  await until(()=>panelWindow('Review')?.isVisible(),'standalone Review');
  await mouseClick(panelWindow('Review'),'.window-close');
  await until(()=>BrowserWindow.getAllWindows().length===1,'close button docked Review');
  assert.equal(await has(main,'.review-file-row.active'),true);

  await click(main,byTitle('Separate Chat window'));
  await click(main,byTitle('Separate Review window'));
  await until(()=>panelWindow('Chat')?.isVisible()&&panelWindow('Review')?.isVisible(),'both windows before exit');
  await checkSessionSidebar(panelWindow('Chat'));
  await evaluate(main,"window.revu.setDirty(true);return window.revu.windowControl('isMaximized');");
  let prompted=false;
  dialog.showMessageBox=async(_window,options)=>{
    assert.equal(options.title,'Unsaved Changes');
    prompted=true;return {response:0};
  };
  main.close();
  await until(()=>prompted,'unsaved file prompt');
  assert.equal(BrowserWindow.getAllWindows().length,3);
  await evaluate(main,"window.revu.setDirty(false);return window.revu.windowControl('isMaximized');");
}

app.on('web-contents-created',(_event,web)=>{
  web.on('console-message',event=>{if(event.level==='error')console.error('Renderer:',event.message);});
});
app.once('browser-window-created',(_event,main)=>{
  main.once('show',()=>run(main).then(()=>{
    console.log('Panel window integration checks passed.');
    if(checkStartup||checkChatPath||checkChatNavigation||checkBranchNavigation||checkChunkNavigation||checkLongLines)app.exit(0);else main.close();
  }).catch(error=>{console.error(error);app.exit(1);}));
});
require('../dist-electron/main.cjs');
