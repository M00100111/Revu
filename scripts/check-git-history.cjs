const assert = require('node:assert/strict');
const {writeFileSync} = require('node:fs');
const {join} = require('node:path');

module.exports = async function checkHistory({win,repository,remote,git,click,has,contents,evaluate,until,input,close,chooseProject}) {
  const run = (...args) => git(repository, ...args);
  const file = 'nested/history sample.txt';
  const write = lines => writeFileSync(join(repository,file), lines.join('\n')+'\n');
  const base = Array.from({length:20}, (_,i) => 'line ' + i);
  const commit = message => {
    run('add','--',file);
    run('commit','-qm',message);
    return run('rev-parse','HEAD');
  };
  run('config','user.name','History Fixture');
  run('config','user.email','history@example.invalid');
  run('switch','--orphan','history-main');
  write(base);
  const root = commit('Initial history sample');
  run('switch','-qc','history-side');
  const side = [...base];
  side[19] = 'side ending';
  write(side);
  const topic = commit('Change the ending');
  run('switch','-q','history-main');
  const main = [...base];
  main[0] = 'main beginning';
  write(main);
  const mainTip = commit('Change the beginning');
  const longName = 'very-long-feature-name-for-checking-history-column-width';
  run('branch',longName,mainTip);
  run('branch',longName+'-a',root);
  run('branch',longName+'-b',root);
  run('merge','--no-ff','-qm','Combine both changes','history-side');
  const merge = run('rev-parse','HEAD');
  const short = run('rev-parse','--short',merge);
  run('branch','history-alias');
  run('branch','another-alias');
  run('switch','-qc','history-unmerged');
  run('commit','--allow-empty','-qm','Unmerged local tip');
  const unmerged = run('rev-parse','HEAD');
  run('switch','-q','history-main');
  git(remote,'switch','-q','main');
  git(remote,'-c','user.name=History Fixture','-c','user.email=history@example.invalid',
    'commit','--allow-empty','-qm','Remote tip fetched by the History filter');
  const remoteHead = git(remote,'rev-parse','refs/heads/main');

  const row = sha => '.git-commit-row[data-sha="'+sha+'"]';
  const selected = sha => has(win,row(sha)+'[aria-pressed=true]');
  const tap = (css, text) => click(win,css,text);
  const view = name => tap('[aria-label="Git view"] button',name);
  const historyButton = text => tap('.git-commit-history button',text);
  async function menu(sha, label) {
    await until(()=>has(win,row(sha)),'commit '+sha);
    await evaluate(win,css=>document.querySelector(css).dispatchEvent(
      new MouseEvent('contextmenu',{bubbles:true,clientX:250,clientY:180})), row(sha));
    await tap('[role=menuitem]',label);
  }
  async function execute(title, expected) {
    const dialog = 'dialog[aria-label="'+title+'"]';
    await tap(dialog+' button','Execute');
    if (expected) {
      const output = 'dialog[aria-label="'+title.split(' ')[0]+' output"]';
      await until(()=>has(win,output+' .git-execution-list[aria-busy="false"] [data-status="'+expected+'"]'),title+' execution output');
      await tap(output+' [aria-label="Close"]');
    }
    await until(async()=>!await has(win,dialog),title+' completes');
  }
  await chooseProject(win,'nested');
  await view('History');
  await until(()=>selected(merge),'HEAD is selected in Current');
  assert.deepEqual(await evaluate(win,()=>[...document.querySelectorAll('.git-history-head [role=columnheader]')].map(node=>node.textContent)),
    ['Graph','Branch','Commit message','Date','Author','SHA']);
  assert.ok(await has(win,row(merge)+' svg[aria-label="Current HEAD"]'));
  const tags = sha => evaluate(win,css=>[...document.querySelector(css+' .git-history-branches').children].map(tag=>({
    text:tag.textContent,title:tag.title,width:tag.getBoundingClientRect().width,clipped:tag.scrollWidth>tag.clientWidth
  })),row(sha));
  assert.deepEqual((await tags(merge)).map(tag=>tag.text),['history-main','+2']);
  await tap(row(merge)+' button.git-history-overflow');
  const badge = '[aria-label="Branches at this commit"]';
  await until(async()=>(await contents(win,badge)).includes('history-alias'),'all branch names at the merge');
  await evaluate(win,()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
  assert.ok(await has(win,row(topic)), 'Current includes a merged branch');
  assert.equal(await has(win,row(unmerged)),false);
  await historyButton('All');
  await until(()=>has(win,row(unmerged)),'All includes the unmerged local tip');
  assert.equal(await has(win,row(remoteHead)),false);
  await historyButton('On');
  await until(()=>has(win,row(remoteHead)),'Remotes includes remote-only history');
  assert.equal(run('rev-parse','refs/remotes/origin/main'),remoteHead);
  await view('Status');
  await view('History');
  await until(async()=>await has(win,row(unmerged)) && await has(win,row(remoteHead)),
    'History restores All and Remotes On after switching to Status');
  await tap('[aria-label="Git Command History"]');
  await click(win,'button[aria-label="Show automatic commands"]');
  await until(async()=>/git fetch --all[\s\S]*Auto[\s\S]*Succeeded/.test(await contents(win,'dialog')),'background Fetch is logged as Auto');
  await close(win);
  await tap('.git-commit-history button[aria-label="Auto Fit"]');
  const fitted = await evaluate(win,()=>JSON.parse(localStorage.getItem('revu-git-history-columns')));
  assert.equal(fitted.widths.length,6);
  assert.equal(fitted.widths[1],340,'two 160px badges, a 4px gap and 16px cell padding');
  const pair = await tags(root);
  assert.deepEqual(pair.map(tag=>tag.title),[longName+'-a',longName+'-b']);
  assert.ok(pair.every(tag=>tag.width===160 && tag.clipped));
  assert.equal((await tags(mainTip))[0].width,160,'a lone long badge also observes the Auto Fit cap');
  const dragBranchWidth = async width => {
    const {x,y,delta} = await evaluate(win,width=>{
      const handle=document.querySelector('[aria-label="Resize Branch"]');
      handle.scrollIntoView({block:'nearest',inline:'nearest'});
      const bounds=handle.getBoundingClientRect();
      return {x:Math.round(bounds.left+bounds.width/2),y:Math.round(bounds.top+bounds.height/2),
        delta:width-handle.parentElement.getBoundingClientRect().width};
    },width);
    win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,x,y});
    win.webContents.sendInputEvent({type:'mouseMove',modifiers:['leftButtonDown'],x:x+delta,y});
    win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,x:x+delta,y});
    await until(()=>evaluate(win,width=>JSON.parse(localStorage.getItem('revu-git-history-columns')).widths[1]===width,width),'manually sized branch column');
  };
  await dragBranchWidth(120);
  const narrow = await tags(root);
  assert.deepEqual(narrow.map(tag=>tag.text),[longName+'-a','+1']);
  assert.ok(narrow[0].clipped && !narrow[1].clipped);
  await dragBranchWidth(250);
  assert.ok((await tags(mainTip))[0].width>160,'manual widening reveals more of a long name');
  await historyButton('Off');
  await until(async()=>!await has(win,row(remoteHead)),'hiding remotes');
  await historyButton('Current');
  await view('Status');
  await view('History');
  await until(()=>has(win,row(mainTip)),'History restored');
  assert.ok((await tags(mainTip))[0].width>160,'manual branch width survives reopening History');
  await tap(row(merge));
  await historyButton('Parent 1');
  await until(async()=>(await contents(win,'.git-commit-file-diff')).includes('side ending'),'changes against the first parent');
  const gap = '.git-commit-file-diff button.git-code-gap';
  const context = () => evaluate(win, () => [...document.querySelectorAll('.git-commit-file-diff .context code')].map(line=>line.textContent));
  await tap(gap);
  assert.deepEqual(await context(),base.slice(13,19),'show three earlier lines against the first parent');
  await tap('.git-commit-file-diff button[aria-label="View File"]');
  const title = parent => 'history sample.txt · '+short+' · P'+parent;
  const activeTab = () => contents(win,'.tab.active');
  await until(async()=>(await activeTab()).includes(title(1)),'fixed first-parent preview');
  await historyButton('Parent 2');
  await until(async()=>(await contents(win,'.git-commit-file-diff')).includes('main beginning'),'changes against the second parent');
  assert.deepEqual(await context(),base.slice(1,4),'new comparison starts with three context lines');
  await tap(gap);
  assert.deepEqual(await context(),base.slice(1,7),'show three later lines against the second parent');
  assert.ok((await activeTab()).includes(title(1)));
  await tap('.git-commit-file-diff button[aria-label="View File"]');
  await until(async()=>(await activeTab()).includes(title(2)),'second-parent preview');
  await historyButton('Parent 1');
  await tap('.git-commit-file-diff button[aria-label="View File"]');
  await until(async()=>(await activeTab()).includes(title(1)),'opening the same comparison selects the first tab');
  assert.equal(await evaluate(win,text=>[...document.querySelectorAll('.tab')].filter(tab=>tab.textContent.includes(text)).length,title(1)),1);

  await menu(merge,'Revert this commit');
  await tap('dialog button','2');
  await until(async()=>(await contents(win,'dialog')).includes('-n -m 2 '+merge),'revert relative to parent 2');
  await close(win);
  await menu(merge,'Merge into current branch');
  assert.ok((await contents(win,'dialog')).includes('git merge '+merge));
  await close(win);
  await menu(merge,'Rebase onto this commit');
  assert.ok((await contents(win,'dialog')).includes('git rebase '+merge));
  await close(win);

  await menu(root,'Checkout from this commit');
  await input(win,'New branch name','history-action');
  await execute('Checkout');
  await until(()=>has(win,'.git-detail[aria-label="Status"]'),'checking out a new branch opens Status');
  assert.equal(run('rev-parse','HEAD'),root);
  await view('History');
  await historyButton('All');
  await menu(topic,'Cherry-pick this commit');
  await execute('Cherry-pick this commit','Succeeded');
  await until(()=>has(win,'.git-detail[aria-label="Status"]'),'cherry-pick with Auto commit Off opens Status');
  assert.equal(run('rev-parse','HEAD'),root);
  assert.equal(run('diff','--cached','--name-only'),file);
  await view('History');
  await historyButton('All');
  await menu(merge,'Reset to this commit');
  await tap('dialog button','Hard');
  assert.ok((await contents(win,'dialog')).includes('Uncommitted changes to tracked files may be lost.'));
  await execute('Reset to this commit');
  await until(()=>selected(merge),'reset selects the new HEAD in History');
  assert.equal(run('rev-parse','HEAD'),merge);

  const conflicting = [...main];
  conflicting[19] = 'new local ending';
  write(conflicting);
  const original = commit('Change the same ending again');
  await menu(topic,'Cherry-pick this commit');
  await execute('Cherry-pick this commit','Conflict');
  const continueButton = 'button[aria-label="Continue"]';
  await until(()=>has(win,continueButton+':disabled'),'a no-commit conflict opens Status with Continue disabled');
  conflicting[19] = 'resolved ending';
  write(conflicting);
  await tap('section[aria-label="Conflicts"] button[aria-label="Stage '+file+'"]');
  await tap(continueButton);
  await until(async()=>!await has(win,continueButton),'Continue finishes the no-commit cherry-pick');
  assert.ok(await has(win,'.git-detail[aria-label="Status"]'));
  assert.equal(run('rev-parse','HEAD'),original);
  assert.ok(run('show',':'+file).endsWith('resolved ending'));
  const resolution=commit('Record the resolved ending');
  await view('History');
  await until(()=>has(win,row(resolution)),'resolved commit appears in History');
  await menu(resolution,'Revert this commit');
  await execute('Revert this commit','Succeeded');
  assert.equal(run('rev-parse','HEAD'),resolution);
  assert.equal(run('show',':'+file),run('show',original+':'+file));
};
