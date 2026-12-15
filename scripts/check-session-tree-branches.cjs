// Run with Electron. Uses an isolated profile and the real Session Tree dialog.
const {app,BrowserWindow}=require('electron');
const {buildSync}=require('esbuild');
const assert=require('node:assert/strict');
const {mkdtempSync,readFileSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join,resolve}=require('node:path');
const {pathToFileURL}=require('node:url');
const {setTimeout:delay}=require('node:timers/promises');
app.setPath('userData',mkdtempSync(join(tmpdir(),'revu-tree-branches-')));
app.whenReady().then(async()=>{
  const win=new BrowserWindow({width:550,height:600,show:false,webPreferences:{backgroundThrottling:false}});
  try{
    await win.loadFile(resolve('tests/fixtures/citationUi.html'));
    const web=win.webContents,run=js=>web.executeJavaScript(js);
    const bundle=buildSync({entryPoints:['tests/fixtures/sessionTreeBranchesUi.tsx'],bundle:true,write:false,jsx:'automatic',
      define:{'process.env.NODE_ENV':'"production"','import.meta.url':JSON.stringify(pathToFileURL(resolve('src/Icon.tsx')).href)}});
    await web.insertCSS(readFileSync('src/styles.css','utf8'));await run(bundle.outputFiles[0].text);
    const group='[aria-label="Session branches"]',button=n=>group+' button[aria-label="Branch '+n+'"]';
    const click=selector=>run('document.querySelector('+JSON.stringify(selector)+').click()');
    const count=selector=>run('document.querySelectorAll('+JSON.stringify(selector)+').length');
    const until=async(check,label)=>{const deadline=Date.now()+4000;while(!await check()){if(Date.now()>deadline)throw Error(label);await delay(30);}};
    await until(async()=>await count(group+' button:enabled')===40,'loaded branches');
    assert.ok(await run(`(()=>{const group=document.querySelector('.session-tree-branches'),view=document.querySelector('.session-tree-view');
      const a=group.getBoundingClientRect(),b=view.getBoundingClientRect(),dialog=document.querySelector('.session-tree-dialog').getBoundingClientRect();
      return group.scrollWidth>group.clientWidth&&a.width>32&&a.left>=b.right&&a.top<b.bottom&&a.bottom>b.top&&a.right<=dialog.right;})()`),
      'numbers scroll inside their own row to the right of Tree and Active');
    await click(button(1));assert.deepEqual(await run('branchTest.calls'),[1],'a highlighted branch can advance from an intermediate node');
    assert.equal(await count(group+' button:enabled'),0);
    const ordinaryNode=".session-tree-text[title='assistant: tip-2']";
    const doubleClickNode=()=>run("document.querySelector("+JSON.stringify(ordinaryNode)+").dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
    const summaryPrompt='[aria-label="Summarize branch"]';
    await doubleClickNode();assert.equal(await count(summaryPrompt),0,'a number switch excludes ordinary tree navigation');
    await run('branchTest.finish()');
    await until(async()=>(await run("document.querySelector('.session-tree-row.selected')?.textContent")).includes('tip-1'),'selected branch 1 tip');
    await doubleClickNode();assert.equal(await count(summaryPrompt),1);
    assert.equal(await count(group+' button:enabled'),0,'numbers cannot interrupt ordinary tree navigation');
    await click(summaryPrompt+' footer button');
    await run("document.querySelector("+JSON.stringify(ordinaryNode)+").dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))");
    await until(async()=>await count('[role="menuitem"]')>0,'tree node actions');
    assert.deepEqual(await run("[...document.querySelectorAll('[role=menuitem]')].slice(0,2).map(b=>[b.textContent,b.classList.contains('separator')])"),
      [['Navigate',false],['Detail',true]],'Navigate precedes a divider and the existing actions');
    await click('[role="menuitem"]');
    await until(async()=>await count(summaryPrompt)===1,'Navigate opens the same summary options as a double click');
    await click(summaryPrompt+' footer button');
    await click('.session-tree-fold'); // hide the tips before switching
    await run("branchTest.live('tip-2',true)");await until(()=>run('branchTest.pending()'),'background tree refresh');
    await click(button(40));await run('branchTest.finish()');
    await until(async()=>await count(button(40)+'[aria-pressed="true"]')===1,'current branch 40');
    await run('branchTest.release();new Promise(resolve=>setTimeout(resolve,0))');
    assert.match(await run("document.querySelector('.session-tree-row.selected').textContent"),/tip-40/);
    assert.ok(await run("document.querySelector('.session-tree-branches').scrollLeft>0"),'current number is in view');
    assert.equal(await count('[aria-label="Session Tree"][role="dialog"]'),1);
    const removeLabel=async()=>{
      await run("document.querySelector('.session-tree-label').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))");
      await until(async()=>await count('[role="menuitem"]')>0,'label actions');
      await run("[...document.querySelectorAll('[role=menuitem]')].find(b=>b.textContent==='Remove Label').click()");
    };
    await removeLabel();await until(async()=>(await run('branchTest.notices')).includes('Label failed'),'label error');
    assert.deepEqual(await run('branchTest.changes'),[],'failed label cannot invalidate entries');
    await removeLabel();await until(async()=>(await run('branchTest.changes')).length===1,'successful label refresh');
    await click(button(3));await run('branchTest.finish(true)');
    assert.equal(await count(button(40)+'[aria-pressed="true"]'),1,'cancel leaves the branch unchanged');
    await run('branchTest.render(40,true,40)');await click(button(2));
    assert.equal(await count(group+' button:enabled'),0);
    assert.deepEqual(await run('branchTest.calls'),[1,40,3],'busy numbers cannot switch branches');
    await run('branchTest.render(1,false,1)');assert.equal(await count(group),0,'one branch needs no selector');
    await run('branchTest.render(2,false,1)');
    const measureTwoBranches=async width=>{
      win.setContentSize(width,600);
      await until(()=>run('window.innerWidth==='+width),'wide toolbar at '+width+'px');
      return run(`(()=>{const rect=selector=>document.querySelector(selector).getBoundingClientRect();
        return {gap:rect('.session-tree-filters').left-rect('.session-tree-branches').right,
          search:rect('.session-tree-toolbar > input').width,toolbar:rect('.session-tree-toolbar').width};})()`);
    };
    const compact=await measureTwoBranches(980),wide=await measureTwoBranches(1120);
    assert.equal(wide.gap,10,'exactly 10px between the branch-number and Default filter group borders');
    assert.ok(wide.toolbar>compact.toolbar+20,'the wider window gives the toolbar more room');
    assert.ok(Math.abs((wide.search-compact.search)-(wide.toolbar-compact.toolbar))<1,
      'all additional toolbar width goes to the search field');
    for(const theme of ['light','dark']){
      const styles=await run(`(()=>{document.documentElement.dataset.theme=${JSON.stringify(theme)};
        const sample=(el,properties)=>Object.fromEntries(properties.map(property=>[property,getComputedStyle(el)[property]]));
        const groupProperties=['borderTopWidth','borderTopStyle','borderTopColor','borderRadius','padding','backgroundColor'];
        const buttonProperties=['color','backgroundColor','borderRadius','padding','fontSize','fontWeight','height'];
        return ['.session-tree-view','.session-tree-branches'].map(selector=>{const el=document.querySelector(selector);
          return {frame:sample(el,groupProperties),selected:sample(el.querySelector('[aria-pressed="true"]'),buttonProperties),
            unselected:sample(el.querySelector('[aria-pressed="false"]'),buttonProperties)};});})()`);
      const [view,numbers]=styles;
      assert.ok(parseFloat(numbers.frame.borderTopWidth)>0&&numbers.frame.borderTopStyle==='solid',theme+' branch group has a visible border');
      assert.deepEqual(numbers,view,theme+' branch group matches Tree/Active frame and selected and unselected buttons');
      assert.notEqual(numbers.selected.backgroundColor,numbers.unselected.backgroundColor,theme+' selected number remains distinguishable');
    }
    await run("branchTest.live('tip-9')");
    const leaf=".session-tree-text[title='assistant: tip-9']";
    await until(()=>run("!!document.querySelector("+JSON.stringify(leaf)+").closest('.session-tree-row').querySelector('.session-tree-path.active')"),'updated live tree');
    const openLeaf=()=>run("document.querySelector("+JSON.stringify(leaf)+").dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
    await openLeaf();assert.ok((await run('branchTest.notices')).includes('Already at this point.'));
    await run('branchTest.edit(true)');await openLeaf();assert.equal(await count(summaryPrompt),1,'explicit tip can navigate to its actual parent');
    await require('./check-session-tree-graph.cjs')({win,run,until,count});
    console.log('Session Tree branch selector checks passed.');win.destroy();app.quit();
  }catch(error){console.error(error);app.exit(1);}
}).catch(error=>{console.error(error);app.exit(1);});
