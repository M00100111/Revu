// After npm run build, run Electron with this script. All edits stay in a temporary profile.
const {app}=require('electron');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {mkdirSync,mkdtempSync,readFileSync,statSync,writeFileSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join,resolve}=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');

const profile=mkdtempSync(join(tmpdir(),'revu-save-all-'));
function fixture(project,file,initial) {
  const root=join(profile,project), path=join(root,file);
  mkdirSync(root);
  writeFileSync(path,initial);
  const git=(...args)=>execFileSync('git',args,{cwd:root,windowsHide:true});
  git('init','-q');
  git('add','--',file);
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgSign=false','commit','-qm','Initial');
  return {root,project,file,path,initial};
}
delete process.env.REVU_DEV_URL;
process.env.GIT_CONFIG_NOSYSTEM='1';
process.env.GIT_CONFIG_GLOBAL=join(profile,'global.gitconfig');
process.env.PI_CODING_AGENT_DIR=join(profile,'pi-agent');
process.env.PI_CODING_AGENT_SESSION_DIR=join(profile,'pi-sessions');
const a=fixture('Alpha','alpha.txt','InitialAlpha'),b=fixture('Beta','beta.txt','InitialBeta');
writeFileSync(join(profile,'open-folders.json'),JSON.stringify([a.root,b.root]));
app.setPath('userData',profile);
app.setAppPath(resolve(__dirname,'..'));

async function until(check,label) {
  const deadline=Date.now()+15000;
  do {if(await check())return;await delay(40);}while(Date.now()<deadline);
  throw new Error('Timed out waiting for '+label);
}
const disk=f=>readFileSync(f.path,'utf8');
const modified=f=>statSync(f.path,{bigint:true}).mtimeNs;

async function run(win) {
  const web=win.webContents;
  const evaluate=(fn,...args)=>web.executeJavaScript('('+fn+')(...'+JSON.stringify(args)+')',true);
  const click=selector=>until(()=>evaluate(css=>{
    const el=document.querySelector(css);
    if(!el||el.disabled)return false;
    el.click();return true;
  },selector),'click '+selector);
  const exists=selector=>evaluate(css=>!!document.querySelector(css),selector);
  const bar='button.window-save[aria-label="Save All"]',dialog='dialog[open]',action=dialog+' button.agent-primary';
  const saveDialog='dialog[open][aria-label="Save All"]';
  const row=(f,mode)=>dialog+' section[aria-label="'+f.project+'"] button[role="switch"][title="'+mode+' '+f.file+'"]';
  const editor='.main .editor-container .view-lines';
  const visibleText=()=>evaluate(css=>document.querySelector(css)?.textContent,editor);
  const shows=text=>until(async()=>await visibleText()===text,'editor to display '+text);
  const openFile=async(f,text)=>{
    await click('button.tree-row[title="'+f.file+'"]');
    await shows(text);
  };
  const key=(keyCode,modifiers=[])=>{
    web.sendInputEvent({type:'keyDown',keyCode,modifiers});
    web.sendInputEvent({type:'keyUp',keyCode,modifiers});
  };
  const edit=async text=>{
    win.focus();
    const point=await evaluate(css=>{
      const r=document.querySelector(css+' .view-line').getBoundingClientRect();
      return {x:Math.round(r.left+5),y:Math.round(r.top+r.height/2)};
    },editor);
    web.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});
    web.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});
    key('A',['control']);
    await web.insertText(text);
    await shows(text);
  };
  const toolbarDisabled=()=>evaluate(css=>document.querySelector(css)?.disabled,bar);
  const openDialog=async()=>{
    await click(bar);
    await until(()=>exists(saveDialog),'Save All dialog');
  };
  const checkSelection=async(f,mode,on)=>assert.equal(
    await evaluate(css=>document.querySelector(css)?.getAttribute('aria-checked'),row(f,mode)),String(on));
  const dialogClosed=()=>until(async()=>!await exists(dialog),'dialog closed');
  const chooseDiscard=async()=>{
    await openDialog();
    await click(dialog+' [role="group"][aria-label="Mode"] button:nth-child(2)');
    await checkSelection(a,'Discard',true);
    await checkSelection(b,'Discard',true);
    await click(row(b,'Discard'));
    await checkSelection(b,'Discard',false);
    await click(action);
    await until(()=>exists(dialog+' .save-all-confirm'),'second Discard confirmation');
    assert.deepEqual(await evaluate(css=>[...document.querySelectorAll(css+' li code')].map(el=>el.textContent),dialog),[a.file]);
  };

  await openFile(a,a.initial);
  assert.equal(await toolbarDisabled(),true);
  await edit('SavedDirectly');
  await click(bar);
  await until(()=>disk(a)==='SavedDirectly','single active edit saved directly');
  assert.equal(await exists(dialog),false);
  await until(()=>toolbarDisabled(),'toolbar disabled after saving');

  await edit('SaveOnlyAlpha');
  await click('button.activity-button[aria-label="Settings"]');
  await until(()=>exists('.settings-main'),'Settings');
  await openDialog();
  await checkSelection(a,'Save',true);
  await click(dialog+' [aria-label="Close"]');
  await dialogClosed();
  assert.equal(disk(a),'SavedDirectly');
  await click('button.activity-button[aria-label="File"]');
  await openFile(b,b.initial);
  await openDialog();
  await checkSelection(a,'Save',true);
  assert.equal(await evaluate(css=>document.querySelectorAll(css+' li').length,dialog),1);
  await click(dialog+' [aria-label="Close"]');
  await dialogClosed();
  assert.equal(disk(a),'SavedDirectly');
  await edit('KeepBetaDraft');
  await openDialog();
  await checkSelection(a,'Save',true);
  await checkSelection(b,'Save',true);
  await click(row(b,'Save'));
  await click(action);
  await dialogClosed();
  assert.equal(disk(a),'SaveOnlyAlpha');
  assert.equal(disk(b),b.initial);
  await shows('KeepBetaDraft');

  await openFile(a,'SaveOnlyAlpha');
  await edit('SavedByShortcut');
  key('S',['control']);
  await until(()=>disk(a)==='SavedByShortcut','Ctrl+S to save the active file');
  assert.equal(disk(b),b.initial);
  assert.equal(await exists(dialog),false);
  assert.equal(await toolbarDisabled(),false);

  await edit('DiscardOnlyAlpha');
  const times=[modified(a),modified(b)];
  await chooseDiscard();
  await shows('DiscardOnlyAlpha');
  assert.equal(disk(a),'SavedByShortcut');
  assert.equal(disk(b),b.initial);
  await click(dialog+' button.save-all-back');
  await checkSelection(b,'Discard',false);
  await click(dialog+' [aria-label="Close"]');
  await dialogClosed();
  await shows('DiscardOnlyAlpha');
  await openFile(b,'KeepBetaDraft');
  await openFile(a,'DiscardOnlyAlpha');
  await chooseDiscard();
  await click(action);
  await dialogClosed();
  await shows('SavedByShortcut');
  assert.equal(disk(a),'SavedByShortcut');
  assert.equal(disk(b),b.initial);
  assert.deepEqual([modified(a),modified(b)],times,'Discard must not rewrite either file');
  await openDialog();
  assert.deepEqual(await evaluate(css=>[...document.querySelectorAll(css+' li code')].map(el=>el.textContent),dialog),[b.file]);
  await click(dialog+' [aria-label="Close"]');
  await openFile(b,'KeepBetaDraft');
  await openFile(a,'SavedByShortcut');
  await edit('SaveAcrossProjects');
  await openDialog();
  await click(action);
  await dialogClosed();
  assert.deepEqual([disk(a),disk(b)],['SaveAcrossProjects','KeepBetaDraft']);
  await until(()=>toolbarDisabled(),'no drafts remaining across projects');
  for(const f of [a,b]){
    assert.equal(execFileSync('git',['show',':'+f.file],{cwd:f.root,encoding:'utf8',windowsHide:true}),f.initial);
  }
  console.log('Save All desktop checks passed.');
}
app.once('browser-window-created',(_event,win)=>win.once('show',()=>run(win).then(()=>app.exit(0)).catch(async error=>{
  console.error(error);
  console.error(await win.webContents.executeJavaScript('document.querySelector("dialog[open]")?.innerText || document.body.innerText.slice(0,1600)').catch(()=>null));
  app.exit(1);
})));
require('../dist-electron/main.cjs');
