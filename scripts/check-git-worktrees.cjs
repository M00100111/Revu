// Run with Electron after npm run build. All worktrees and settings live in a fresh temporary profile.
const {app, dialog} = require('electron');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {basename, join, normalize, resolve} = require('node:path');
const {setTimeout:delay} = require('node:timers/promises');

const profile = mkdtempSync(join(tmpdir(),'revu-worktree-ui-'));
const root = join(profile,'main repo');
const linked = join(profile,'feature tree');
const review = join(profile,'review tree');
const movedParent = join(profile,'new parent');
const moved = join(movedParent,'renamed feature');
const stale = join(profile,'stale worktree');
const repaired = join(profile,'new external location');
const prunable = join(profile,'deleted worktree');
const openFolders = join(profile,'open-folders.json');
const git = (...args) => execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true}).trim();
delete process.env.REVU_DEV_URL;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CONFIG_GLOBAL = join(profile,'global.gitconfig');
process.env.PI_CODING_AGENT_DIR = join(profile,'pi-agent');
process.env.PI_CODING_AGENT_SESSION_DIR = join(profile,'pi-sessions');
mkdirSync(root);
mkdirSync(movedParent);
git('init','-q','-b','main');
git('-c','user.name=Fixture','-c','user.email=test@example.invalid','-c','commit.gpgSign=false',
  'commit','-q','--allow-empty','-m','Initial');
git('worktree','add','-q','-b','feature',linked);
git('worktree','add','-q','-b','review',review);
git('config','branch.main.revuPinned','true');
git('config','branch.review.revuPinned','true');
mkdirSync(join(review,'client'));
mkdirSync(join(linked,'client'));
git('worktree','add','-q','-b','repair-example',stale);
git('worktree','add','-q','--detach',prunable);
const draft='topic/mod-tests';
git('branch',draft);
git('config','branch.'+draft+'.revuPinned','true');
git('remote','add','origin',root);
git('update-ref','refs/remotes/origin/main',git('rev-parse','HEAD'));
writeFileSync(join(root,'editor.txt'),'Keep this file active.');
writeFileSync(openFolders,JSON.stringify([root,linked,join(linked,'client'),stale,join(review,'client')]));
// Simulate external moves while Revu is closed, including a previously open File project.
renameSync(stale,repaired);
renameSync(prunable,join(profile,'offline disposable tree'));
app.setPath('userData',profile);
app.setAppPath(resolve(__dirname,'..'));

async function run(win) {
  const evaluate = (fn,...args) => win.webContents.executeJavaScript('('+fn+')(...'+JSON.stringify(args)+')',true);
  async function until(check,label) {
    const deadline = Date.now()+15000;
    do {
      if(await check()) return;
      await delay(70);
    } while(Date.now()<deadline);
    throw new Error('Timed out waiting for '+label);
  }
  const dialogSelector = name => 'dialog[aria-label="'+name+'"]';
  const rowSelector = path => '.git-worktree-row[aria-label="'+path.replaceAll('\\','\\\\')+'"]';
  const click = (selector,label) => until(()=>evaluate((selector,label)=>{
    const button=[...document.querySelectorAll(selector)].find(item=>!label || item.textContent.trim()===label || item.getAttribute('aria-label')===label);
    if(!button || button.disabled) return false;
    button.click();
    return true;
  },selector,label),'click '+(label || selector));
  const setValue = (label,value) => evaluate((label,value)=>{
    const input = document.querySelector('input[aria-label="'+label+'"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);
    input.dispatchEvent(new Event('input',{bubbles:true}));
  },label,value);
  const fieldValue = label => evaluate(label=>document.querySelector('input[aria-label="'+label+'"]')?.value,label);
  const open = async () => {
    await click('button[aria-label="Worktree"]');
    await until(()=>evaluate(()=>!!document.querySelector('.git-worktree-row')),'worktree inventory');
  };
  const execute = async name => {
    const panel = dialogSelector(name);
    await click(panel+' button','Execute');
    await until(()=>evaluate(selector=>!document.querySelector(selector),panel),name+' completed');
  };
  function roots() {return JSON.parse(readFileSync(openFolders,'utf8')).map(path=>normalize(path));}
  const projectOpen = path => roots().includes(normalize(path));
  const rowAction = (path,label) => click(rowSelector(path)+' button',label);
  const openDisabled = path => evaluate(row=>[...document.querySelectorAll(row+' button')].find(button=>button.textContent==='Open')?.disabled,rowSelector(path));
  const gitProjectSelector = 'aside[aria-label="Git"] .project-dropdown-trigger';
  const selectedGitProject = () => evaluate(selector=>document.querySelector(selector)?.textContent.trim(),gitProjectSelector);
  const currentPaths = () => evaluate(()=>[...document.querySelectorAll('.git-worktree-row')].filter(item=>
    [...item.querySelectorAll('.git-worktree-tag')].some(tag=>tag.textContent==='Current')
  ).map(item=>item.getAttribute('aria-label')));
  async function assertCurrent(path) {
    await until(async()=>{
      const paths=await currentPaths();
      return await selectedGitProject()===basename(path) && paths.length===1 && normalize(paths[0])===path;
    },'Git project and Current marker both point to '+path);
  }
  await click('.tree-row[title="editor.txt"]');
  const activeFile=()=>evaluate(()=>document.querySelector('.tab.active .tab-select')?.textContent.trim());
  await until(async()=>await activeFile()==='editor.txt','file open in main editor');
  await click('.activity-button[aria-label="Git"]');
  const branchRow=(area,name)=>'section[aria-label="'+area+'"] [data-branch="'+name+'"]';
  const doubleClick=async selector=>until(()=>evaluate(css=>{
    const row=document.querySelector(css);
    if(!row)return false;
    row.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
    return true;
  },selector),'double-click '+selector);
  const openConfirmation=dialogSelector('Open Worktree');
  await open();
  assert.equal(await openDisabled(root),true,'Current root is already open');
  assert.equal(await openDisabled(linked),true,'An inactive open project also disables Open');
  assert.equal(await openDisabled(review),false,'Opening a child folder leaves the worktree root available');
  await click(dialogSelector('Worktree')+' button[aria-label="Close"]');
  for(const area of ['Local','Pinned']){
    await until(()=>evaluate((row,path)=>document.querySelector(row+' .git-branch-marker')?.title===path,branchRow(area,'review'),review),'leaf marker in '+area);
    assert.equal(await evaluate(row=>document.querySelector(row)?.getAttribute('aria-current'),branchRow(area,'main')),'true');
  }
  const missing=branchRow('Local','repair-example');
  assert.deepEqual((await contextMenu(missing)).slice(0,2),['Open','Switch']);
  assert.deepEqual(await evaluate(()=>[...document.querySelectorAll('[role="menuitem"]')].slice(0,2).map(item=>item.disabled)),[true,true]);
  await evaluate(()=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
  await doubleClick(missing);
  await until(()=>evaluate(path=>document.body.innerText.includes('Worktree directory is unavailable: '+path),stale),'unavailable directory warning');
  assert.equal(await evaluate(css=>!!document.querySelector(css),openConfirmation),false);

  await doubleClick(branchRow('Pinned','review'));
  await until(()=>evaluate((css,path)=>document.querySelector(css)?.textContent.includes(path),openConfirmation,review),'subproject alone requires confirmation');
  assert.equal(projectOpen(review),false);
  await click(openConfirmation+' button','Open');
  async function assertGitSelection(path,branch){
    await until(()=>evaluate(row=>document.querySelector(row)?.getAttribute('aria-current')==='true',branchRow('Local',branch)),'current branch '+branch);
    assert.equal(await selectedGitProject(),basename(path));
    assert.equal(projectOpen(path),true);
    assert.equal(await evaluate(()=>document.querySelector('.project-tab[aria-pressed="true"]')?.textContent.trim()),basename(root));
    assert.equal(await activeFile(),'editor.txt');
  }
  await assertGitSelection(review,'review');
  await doubleClick(branchRow('Local','feature'));
  await assertGitSelection(linked,'feature');
  await evaluate(row=>document.querySelector(row).dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})),branchRow('Pinned','main'));
  await assertGitSelection(root,'main');
  assert.deepEqual((await contextMenu(branchRow('Local','feature'))).slice(0,2),['Open','Switch']);
  assert.deepEqual(await evaluate(()=>[...document.querySelectorAll('[role="menuitem"]')].slice(0,2).map(item=>item.disabled)),[false,true]);
  await click('[role="menuitem"]','Open');
  await until(()=>evaluate(()=>!document.querySelector('aside[aria-label="Git"]')),'File activated');
  await until(()=>evaluate(name=>document.querySelector('.project-tab[aria-pressed="true"]')?.textContent.trim()===name,basename(linked)),'target File project activated');
  await click('.activity-button[aria-label="Git"]');
  await until(async()=>await selectedGitProject()===basename(root),'Git remembers its own root');
  assert.equal(git('symbolic-ref','--short','HEAD'),'main');
  await open();
  assert.equal(await openDisabled(review),true,'Open is disabled after adding the worktree root');
  const toolbar = await evaluate(()=>{
    const bar=document.querySelector('.git-toolbar');
    const button=bar.querySelector('button[aria-label="Worktree"]');
    const views=bar.querySelector('[aria-label="Git view"]');
    // A wide toolbar reveals an auto margin accidentally left between the two controls.
    const oldWidth=bar.style.width;
    bar.style.width='680px';
    try {
      const gap=views.getBoundingClientRect().left-button.getBoundingClientRect().right;
      return {tooltip:button.title, adjacent:button.nextElementSibling===views,
        grouped:gap>=0 && gap<=parseFloat(getComputedStyle(bar).columnGap)+1};
    } finally {bar.style.width=oldWidth;}
  });
  assert.deepEqual(toolbar,{tooltip:'git worktree',adjacent:true,grouped:true});
  const headerButtons = await evaluate(()=>[...document.querySelectorAll('dialog[aria-label="Worktree"] > header button')]
    .filter(button=>button.getBoundingClientRect().width>0).map(button=>button.getAttribute('aria-label') || button.textContent.trim()));
  assert.deepEqual(headerButtons,['Prune','Close']);
  const prune = await evaluate(()=>{
    const button=document.querySelector('dialog[aria-label="Worktree"] header button[aria-label="Prune"]');
    return {visibleText:button?.innerText.trim(),hasIcon:!!button?.querySelector('.app-icon')?.getBoundingClientRect().width};
  });
  assert.deepEqual(prune,{visibleText:'',hasIcon:true});
  await rowAction(linked,'Remove');
  await until(()=>evaluate(()=>!!document.querySelector('dialog[aria-label="Remove Worktree"][open]')),'remove confirmation opened');
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});
  win.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'});
  await until(()=>evaluate(()=>!document.querySelector('dialog[aria-label="Remove Worktree"]') &&
    !!document.querySelector('dialog[aria-label="Worktree"][open]')),'Escape returned to worktree manager');
  assert.equal(projectOpen(stale),false,'Reopening skips the missing old path');
  await rowAction(stale,'Repair');
  assert.equal(await fieldValue('Current path'),'');
  dialog.showOpenDialog = async () => ({canceled:false,filePaths:[repaired]});
  await click(dialogSelector('Repair Worktree')+' button','Select');
  await until(async()=>normalize(await fieldValue('Current path'))===repaired,'selected repair directory');
  await execute('Repair Worktree');
  assert.equal(projectOpen(repaired),false);
  await rowAction(repaired,'Open');
  await until(()=>projectOpen(repaired),'Open added repaired worktree to File');
  await until(()=>evaluate(()=>!document.querySelector('aside[aria-label="Git"]') && !document.querySelector('dialog[aria-label="Worktree"]')),'File displayed');
  await click('.activity-button[aria-label="Git"]');
  await click(gitProjectSelector);
  await click('[role="listbox"][aria-label="Git project"] [role="option"]',basename(linked));
  await open();
  await assertCurrent(linked);
  await rowAction(linked,'Lock');
  await setValue('Reason','Portable drive');
  await execute('Lock Worktree');
  assert.ok(git('worktree','list','--porcelain').includes('locked Portable drive'));
  await rowAction(linked,'Unlock');
  await rowAction(linked,'Move');
  assert.equal(normalize(await fieldValue('New path')),linked);
  await setValue('New path',join(profile,basename(moved)));
  dialog.showOpenDialog = async () => ({canceled:false,filePaths:[movedParent]});
  await click(dialogSelector('Move Worktree')+' button','Select');
  await until(async()=>normalize(await fieldValue('New path'))===moved,'selected parent retained edited leaf');
  await execute('Move Worktree');
  await until(()=>projectOpen(moved) && projectOpen(join(moved,'client')) && !projectOpen(linked),'Move restored File roots');
  await assertCurrent(moved);
  await click(dialogSelector('Worktree')+' button','Prune');
  await execute('Prune Worktrees');
  assert.equal(git('worktree','list','--porcelain').includes('prunable'),false);
  await rowAction(moved,'Remove');
  const force = dialogSelector('Remove Worktree')+' [role="switch"][aria-label="Force"]';
  assert.equal(await evaluate(css=>document.querySelector(css)?.getAttribute('aria-checked'),force),'false');
  writeFileSync(join(moved,'untracked.txt'),'local');
  await click(force);
  await execute('Remove Worktree');
  assert.equal(existsSync(moved),false);
  assert.equal(projectOpen(moved),false);
  assert.equal(projectOpen(join(moved,'client')),false);
  assert.equal(git('branch','--list','feature'),'feature');
  await until(async()=>[basename(root),basename(repaired)].includes(await selectedGitProject()),'Git selected a remaining project');
  const fallbackProject = await selectedGitProject();
  await assertCurrent([root,repaired].find(path=>basename(path)===fallbackProject));
  await click(dialogSelector('Worktree')+' header button','Close');
  if(fallbackProject!==basename(root)) {
    await click(gitProjectSelector);
    await click('[role="listbox"][aria-label="Git project"] [role="option"]',basename(root));
  }
  const createPanel=dialogSelector('Worktree');
  const checkbox=createPanel+' [role="switch"][aria-label="Open"]';
  const executeReady=()=>evaluate(css=>[...document.querySelectorAll(css+' button')].some(button=>
    button.textContent.trim()==='Execute' && !button.disabled),createPanel);
  async function contextMenu(row){
    await until(()=>evaluate(css=>{
      const item=document.querySelector(css);
      if(!item)return false;
      item.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:100,clientY:100}));
      return true;
    },row),'context menu for '+row);
    await until(()=>evaluate(()=>!!document.querySelector('[role="menuitem"]')),'context menu');
    return evaluate(()=>[...document.querySelectorAll('[role="menuitem"]')].map(item=>item.textContent));
  }
  async function createDialog(area,name){
    const labels=await contextMenu('section[aria-label="'+area+'"] [data-branch="'+name+'"]');
    assert.equal(labels[labels.indexOf('Checkout')+1],'Worktree');
    await click('[role="menuitem"]','Worktree');
    await until(()=>evaluate(()=>!!document.querySelector('input[aria-label="Worktree path"]')),'creation dialog');
  }
  const sourcePath=join(profile,basename(root)+'-topic-mod-tests');
  const sha=git('rev-parse','HEAD');
  const short=git('rev-parse','--short',sha);
  await click('[aria-label="Git view"] button','History');
  const historyLabels=await contextMenu('.git-commit-row[data-sha="'+sha+'"]');
  assert.equal(historyLabels[historyLabels.indexOf('Checkout from this commit')+1],'Worktree from this commit');
  await click('[role="menuitem"]','Worktree from this commit');
  await until(()=>evaluate(()=>!!document.querySelector('.git-worktree-source')),'History creation dialog');
  assert.deepEqual(await evaluate(()=>{
    const source=document.querySelector('.git-worktree-source');
    return [source.textContent,source.title,document.querySelector('.git-dialog-note').title];
  }),[short,sha,sha]);
  const historyLeaf=basename(root)+'-'+short;
  assert.equal(normalize(await fieldValue('Worktree path')),join(profile,historyLeaf+'-detach'));
  await click(createPanel+' button','Checkout');
  assert.equal(await fieldValue('New branch name'),short+'-new');
  assert.equal(await evaluate(()=>!!document.querySelector('dialog [aria-label="Track"]')),false);
  const historyPath=join(profile,historyLeaf+'-new');
  assert.equal(normalize(await fieldValue('Worktree path')),historyPath);
  await click(checkbox);
  await execute('Worktree');
  assert.equal(git('-C',historyPath,'rev-parse','HEAD'),sha);
  assert.equal(git('-C',historyPath,'symbolic-ref','--short','HEAD'),short+'-new');
  assert.equal(projectOpen(historyPath),false);
  assert.equal(await evaluate(()=>!!document.querySelector('.git-detail[aria-label="History"]')),true);
  await createDialog('Remotes','origin/main');
  const trackSwitch=createPanel+' [role="switch"][aria-label="Track"]';
  const remotePath=join(profile,basename(root)+'-main-detach');
  assert.equal(normalize(await fieldValue('Worktree path')),remotePath);
  assert.equal(await evaluate(css=>document.querySelector(css)===null,trackSwitch),true);
  await click(createPanel+' button','Checkout');
  assert.equal(await fieldValue('New branch name'),'main');
  assert.equal(await evaluate(css=>document.querySelector(css).getAttribute('aria-checked'),trackSwitch),'true');
  await setValue('New branch name','custom-remote');
  const editedRemotePath=join(profile,'custom remote worktree');
  await setValue('Worktree path',editedRemotePath);
  await click(trackSwitch);
  assert.equal(await fieldValue('New branch name'),'custom-remote');
  assert.equal(normalize(await fieldValue('Worktree path')),editedRemotePath);
  assert.equal(await evaluate(css=>document.querySelector(css+' fieldset').textContent.includes('--no-track -b'),createPanel),true);
  await click(createPanel+' button','Detach');
  await click(checkbox);
  await execute('Worktree');
  assert.equal(execFileSync('git',['rev-parse','--abbrev-ref','HEAD'],{cwd:remotePath,encoding:'utf8',windowsHide:true}).trim(),'HEAD');
  await createDialog('Local',draft);
  assert.equal(normalize(await fieldValue('Worktree path')),sourcePath);
  assert.equal(await evaluate(css=>document.querySelector(css).getAttribute('aria-checked'),checkbox),'true');
  await click(checkbox);
  await execute('Worktree');
  assert.equal(execFileSync('git',['symbolic-ref','--short','HEAD'],{cwd:sourcePath,encoding:'utf8',windowsHide:true}).trim(),draft);
  assert.equal(projectOpen(sourcePath),false,'Open off leaves the File projects untouched');
  assert.equal(await selectedGitProject(),basename(root));

  await createDialog('Pinned',draft);
  await until(()=>evaluate((css,path)=>document.querySelector(css)?.innerText.includes(path),createPanel,sourcePath),'occupied branch path');
  assert.equal(await executeReady(),false);
  await click(createPanel+' button','Checkout');
  assert.equal(await fieldValue('New branch name'),draft+'-new');
  const geometry=await evaluate(css=>{
    const panel=document.querySelector(css);
    const command=panel.querySelector('[aria-label="Command preview"]');
    const input=command.querySelector('[aria-label="New branch name"]');
    const source=command.querySelector('.git-worktree-source');
    const select=command.querySelector('.git-worktree-select');
    const style=getComputedStyle(input);
    const canvas=document.createElement('canvas').getContext('2d');
    canvas.font=[style.fontStyle,style.fontWeight,style.fontSize,style.fontFamily].join(' ');
    const available=input.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
    const sourceWidth=source.getBoundingClientRect().width;
    const scroll=command.querySelector('.git-worktree-command-scroll');
    function rightGap(){
      const css=getComputedStyle(command);
      return command.getBoundingClientRect().right-select.getBoundingClientRect().right
        -parseFloat(css.paddingRight)-parseFloat(css.borderRightWidth);
    }
    const result={branchFits:canvas.measureText(input.value).width<=available+1,
      rightAligned:Math.abs(rightGap())<=2};
    const path=command.querySelector('input[aria-label="Worktree path"]');
    const preview=command.querySelector('.git-worktree-path-preview');
    const textY=node=>{
      const range=document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect().top;
    };
    const prefix=command.querySelector('code');
    const sameLine=[prefix,source,preview].map(textY);
    if(Math.max(...sameLine)-Math.min(...sameLine)>1 ||
        Math.abs(input.getBoundingClientRect().top-path.getBoundingClientRect().top)>1 ||
        getComputedStyle(prefix).lineHeight!==getComputedStyle(input).lineHeight)
      throw new Error('Worktree command text is misaligned: '+JSON.stringify(sameLine));
    const oldWidth=panel.style.width;
    const sourceName=source.textContent;
    const initialWidth=panel.offsetWidth;
    try {
      source.textContent=sourceName.repeat(40);
      result.adaptiveWidth=panel.offsetWidth>initialWidth && panel.offsetWidth<=innerWidth;
      panel.style.width='400px';
      result.fullSource=source.getBoundingClientRect().width>sourceWidth && source.scrollWidth<=source.clientWidth+1;
      result.scrollable=scroll.scrollWidth>scroll.clientWidth;
      result.narrowRightAligned=Math.abs(rightGap())<=2;
      result.narrowNoOverflow=command.scrollWidth<=command.clientWidth+1;
    } finally {panel.style.width=oldWidth;source.textContent=sourceName;}
    return result;
  },createPanel);
  assert.deepEqual(geometry,{branchFits:true,rightAligned:true,adaptiveWidth:true,fullSource:true,scrollable:true,narrowRightAligned:true,narrowNoOverflow:true});
  await setValue('New branch name','main');
  await until(()=>evaluate(css=>document.querySelector(css)?.innerText.includes('Branch already exists'),createPanel),'duplicate branch warning');
  assert.equal(await executeReady(),false);
  await setValue('New branch name','fix/edited');
  await until(async()=>normalize(await fieldValue('Worktree path'))===join(profile,basename(root)+'-fix-edited'),'name updates the default path');
  let selectedParent=false;
  dialog.showOpenDialog=async(_win,options)=>{
    assert.equal(normalize(options.defaultPath),profile);
    selectedParent=true;
    return {canceled:false,filePaths:[movedParent]};
  };
  await click(createPanel+' button','Select');
  await until(async()=>selectedParent && normalize(await fieldValue('Worktree path'))===join(movedParent,basename(root)+'-fix-edited'),'parent picker keeps generated leaf');
  await setValue('New branch name','fix/after-select');
  await until(async()=>normalize(await fieldValue('Worktree path'))===join(movedParent,basename(root)+'-fix-after-select'),'name follows within selected parent');
  const deepParent=join(movedParent,'development workspace with a long path','staging directory for branch checkouts');
  mkdirSync(deepParent,{recursive:true});
  const custom=join(deepParent,'custom leaf');
  await evaluate(()=>document.querySelector('input[aria-label="Worktree path"]').focus());
  await setValue('Worktree path',custom);
  await setValue('New branch name','fix/final');
  assert.equal(normalize(await fieldValue('Worktree path')),custom);
  const presentation=await evaluate(()=>{
    const target=document.querySelector('input[aria-label="Worktree path"]');
    const host=target.parentElement;
    const preview=()=>host.querySelector('.git-worktree-path-preview');
    const visible=element=>!!element && element.getBoundingClientRect().width>0 && getComputedStyle(element).visibility!=='hidden';
    target.blur();
    const bounds=target.getBoundingClientRect();
    return {previewShown:visible(preview()),title:target.title,display:preview().textContent,
      width:target.closest('dialog').offsetWidth,x:Math.round(bounds.left+12),y:Math.round(bounds.top+bounds.height/2)};
  });
  assert.equal(presentation.previewShown,true);
  assert.equal(presentation.display,join('...',basename(deepParent),basename(custom)));
  assert.equal(normalize(presentation.title),custom);
  const caret=()=>evaluate(()=>{
    const input=document.querySelector('input[aria-label="Worktree path"]');
    return {focused:input===document.activeElement,start:input.selectionStart,end:input.selectionEnd,
      scroll:input.scrollLeft,width:input.closest('dialog').offsetWidth,value:input.value};
  });
  function clickPath(){
    const point={x:presentation.x,y:presentation.y,button:'left',clickCount:1};
    win.webContents.sendInputEvent({type:'mouseDown',...point});
    win.webContents.sendInputEvent({type:'mouseUp',...point});
  }
  clickPath();
  await until(async()=>{const c=await caret();return c.focused && c.start===custom.length && c.end===custom.length && c.scroll>0;},'first click edits at end');
  assert.equal((await caret()).width,presentation.width);
  assert.equal(normalize((await caret()).value),custom);
  clickPath();
  await until(async()=>(await caret()).end<custom.length,'second click places the caret natively');
  await evaluate(()=>document.querySelector('input[aria-label="New branch name"]').focus());
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Tab'});
  win.webContents.sendInputEvent({type:'keyUp',keyCode:'Tab'});
  await until(async()=>{const c=await caret();return c.focused && c.start===custom.length && c.end===custom.length;},'Tab enters at end');
  assert.equal(await evaluate(css=>document.querySelector(css).getAttribute('aria-checked'),checkbox),'true');
  await execute('Worktree');
  await until(()=>projectOpen(custom),'Open on adds the created tree');
  await until(()=>evaluate(()=>!document.querySelector('aside[aria-label="Git"]')),'Open on activates File');
  assert.equal(execFileSync('git',['symbolic-ref','--short','HEAD'],{cwd:custom,encoding:'utf8',windowsHide:true}).trim(),'fix/final');
  console.log('Worktree desktop checks passed.');
}

app.once('browser-window-created',(_event,win)=>win.once('show',()=>run(win).then(()=>app.exit(0)).catch(async error=>{
  console.error(error);
  console.error(await win.webContents.executeJavaScript('document.querySelector("dialog[open]")?.innerText || document.body.innerText.slice(0,2000)').catch(()=>null));
  app.exit(1);
})));
require('../dist-electron/main.cjs');
