const assert = require('node:assert/strict');
const {existsSync,readFileSync,unlinkSync,writeFileSync} = require('node:fs');
const {join} = require('node:path');

module.exports = async function checkStash({win,plain,git,click,has,contents,evaluate,until,input,chooseProject,sidebar}) {
  assert.equal(git(plain,'stash','list'),'','Stash smoke requires an unused stash list in the test repository');
  let previous;
  if(git(plain,'status','--porcelain')){
    git(plain,'stash','push','-u','-m','Before Stash smoke');
    previous=git(plain,'rev-parse','refs/stash');
    git(plain,'stash','drop','stash@{0}');
  }
  const tracked='stash-controls.txt',untracked='stash-draft [1].txt';
  const trackedPath=join(plain,tracked),untrackedPath=join(plain,untracked);
  const tail=Array.from({length:9},(_,i)=>'unchanged '+i+'\n').join('');
  writeFileSync(trackedPath,'base\n'+tail);
  git(plain,'add','--',tracked);
  git(plain,'commit','-qm','Stash UI fixture','--',tracked);
  writeFileSync(trackedPath,'saved edit\n'+tail);
  const longNote=Array.from({length:200},(_,i)=>'Draft line '+i).join('\n')+'\n';
  writeFileSync(untrackedPath,longNote);

  if(!await has(win,sidebar))await click(win,'.activity-button[aria-label="Git"]');
  if((await contents(win,sidebar+' .project-dropdown-trigger'))!=='plain')await chooseProject(win,'plain');
  await click(win,'[aria-label="Git view"] button','Status');
  const group='section[aria-label="Stash entries"]';
  const header='.git-detail > .explorer-header';
  const create=' button[aria-label="Create stash"]';
  const diff='section[aria-label="Stash diff"]';
  const fileRow=group+' button[aria-label="'+untracked+'"]';
  const dialog=title=>'dialog[aria-label="'+title+'"]';
  const submit=async title=>{
    await click(win,dialog(title)+' button','Execute');
    await until(async()=>!await has(win,dialog(title)),title+' completed');
  };
  const preview=()=>contents(win,dialog('Stash')+' [aria-label="Command preview"]');
  await click(win,header+create);
  assert.ok((await preview()).includes('-u -m "'));
  const messageLayout=()=>evaluate(win,()=>{
    const field=document.querySelector('dialog input[aria-label="Message"]').getBoundingClientRect();
    return {width:field.width,right:field.right,title:document.querySelector('dialog footer .agent-primary').title};
  });
  const included=await messageLayout();
  assert.equal(included.title,'git stash push -u');
  const stashSwitch=await evaluate(win,()=>{
    const group=document.querySelector('dialog [role="group"][aria-label="Untracked files"]');
    const track=group.getBoundingClientRect();
    const insets=Array.from(group.querySelectorAll('button'),button=>{
      const item=button.getBoundingClientRect();
      return [Math.round(item.top-track.top),Math.round(track.bottom-item.bottom)];
    });
    return {height:Math.round(track.height),insets};
  });
  assert.deepEqual(stashSwitch,{height:24,insets:[[3,3],[3,3]]},'Both Stash segments fit evenly inside the track');
  await click(win,dialog('Stash')+' button','Exclude');
  const excluded=await messageLayout();
  assert.equal(excluded.title,'git stash push');
  assert.ok(excluded.width>included.width && excluded.right===included.right);
  assert.ok(!(await preview()).includes('-u'));
  assert.ok(await has(win,'dialog input[placeholder="Message"]'));
  await submit('Stash');
  assert.equal(readFileSync(trackedPath,'utf8'),'base\n'+tail);
  assert.equal(existsSync(untrackedPath),true);
  await click(win,group+create);
  await input(win,'Message','Saved draft');
  assert.equal((await messageLayout()).title,'git stash push -u -m "Saved draft"');
  await submit('Stash');
  await until(async()=>(await contents(win,group+' .git-stash-message'))==='Saved draft','newest stash selected');
  assert.equal(existsSync(untrackedPath),false);
  await click(win,group+' [aria-label="Stash records"] button','1');
  await until(()=>has(win,group+' button[aria-label="'+tracked+'"]'),'older stash file list');
  await click(win,group+' button[aria-label="'+tracked+'"]');
  await click(win,diff+' button.git-code-gap');
  assert.deepEqual(await evaluate(win,css=>[...document.querySelectorAll(css+' .context code')].map(line=>line.textContent),diff),
    ['unchanged 0','unchanged 1','unchanged 2','unchanged 3','unchanged 4','unchanged 5']);
  await evaluate(win,()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})));
  await click(win,group+' [aria-label="Stash records"] button','0');
  await click(win,fileRow);
  await until(async()=>(await contents(win,diff)).includes('Draft line 199'),'untracked file diff');
  assert.equal(await evaluate(win,selector=>{
    const pre=document.querySelector(selector+' .git-code-preview');
    pre.scrollTop=pre.scrollHeight;
    return pre.scrollTop>0 && getComputedStyle(pre,'::-webkit-scrollbar').width==='6px';
  },diff),true);
  await evaluate(win,()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})));
  await until(async()=>!await has(win,diff),'Escape closes the stash diff');
  await click(win,fileRow);
  await until(()=>has(win,diff),'stash diff reopened');
  await evaluate(win,selector=>document.querySelector(selector).dispatchEvent(new PointerEvent('pointerdown',{bubbles:true})),group+' h3');
  await until(async()=>!await has(win,diff),'outside click closes the stash diff');
  await click(win,fileRow);
  await click(win,diff+' button[aria-label="View File"]');
  await until(async()=>(await contents(win,'.tab.active')).includes(untracked+' · Saved draft'),'named stash preview');
  await click(win,group+' button[aria-label="Pop"]');
  assert.equal(await contents(win,dialog('Restore Stash')+' header .git-dialog-note'),'Saved draft');
  assert.ok((await contents(win,dialog('Restore Stash'))).includes('git stash pop stash@{0}'));
  await click(win,dialog('Restore Stash')+' button','Apply');
  assert.ok((await contents(win,dialog('Restore Stash'))).includes('git stash apply stash@{0}'));
  await submit('Restore Stash');
  assert.equal(readFileSync(untrackedPath,'utf8'),longNote);
  assert.equal(git(plain,'stash','list').split('\n').length,2);
  unlinkSync(untrackedPath);
  await click(win,group+' button[aria-label="Pop"]');
  await submit('Restore Stash');
  assert.equal(readFileSync(untrackedPath,'utf8'),longNote);
  await until(async()=>!(await contents(win,group+' .git-stash-message')).includes('Saved draft'),'pop removed the selected stash');
  await click(win,group+' button[aria-label="Drop"]');
  await submit('Drop Stash');
  await until(async()=>!await has(win,group)&&await has(win,header+create),'dropping the last stash restores header button');

  await click(win,header+create);
  await submit('Stash');
  writeFileSync(trackedPath,'second edit\n');
  await click(win,group+create);
  await submit('Stash');
  await until(async()=>await evaluate(win,selector=>document.querySelectorAll(selector).length,group+' [aria-label="Stash records"] button')===2,'two stash entries before clear');
  await click(win,group+' button[aria-label="Clear all stashes"]');
  assert.equal(await contents(win,dialog('Clear All Stashes')+' header .git-dialog-note'),'2 stashes');
  await submit('Clear All Stashes');
  await until(async()=>!await has(win,group)&&await has(win,header+create),'clear empties the stash section');
  assert.equal(git(plain,'stash','list'),'');
  if(previous)git(plain,'stash','apply','--index',previous);
};
