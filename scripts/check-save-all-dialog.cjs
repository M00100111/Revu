const {app,BrowserWindow}=require('electron');
const {buildSync}=require('esbuild');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join,resolve}=require('node:path');
const {pathToFileURL}=require('node:url');

app.setPath('userData',join(tmpdir(),'revu-save-all-ui-test-profile'));
app.whenReady().then(async()=>{
  const win=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false}});
  try{
    const bundle=buildSync({entryPoints:['tests/fixtures/saveAllDialogUi.tsx'],bundle:true,write:false,
      jsx:'automatic',loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"production"',
        'import.meta.url':JSON.stringify(pathToFileURL(resolve('src/Icon.tsx')).href)}});
    await win.loadURL('about:blank');
    const evaluate=expression=>win.webContents.executeJavaScript(expression);
    for(const css of ['styles','GitPage','GitPushDialog','SaveAllDialog'])
      await win.webContents.insertCSS(readFileSync('src/'+css+'.css','utf8'));
    await evaluate(bundle.outputFiles[0].text);
    const click=selector=>evaluate('document.querySelector('+JSON.stringify(selector)+').click()');
    const action='footer .agent-primary',mode='[aria-label="Mode"]',back='footer .save-all-back';
    const first='[role="switch"][aria-label="Save Alpha/src/a.ts"]';
    const note=()=>evaluate("document.querySelector('.git-dialog-note').textContent");
    const selected=()=>evaluate("Array.from(document.querySelectorAll('[role=switch]'), el=>el.ariaChecked)");
    const paths=()=>evaluate("Array.from(document.querySelectorAll('.save-all-project code'),el=>el.textContent)");
    const titles=()=>evaluate("Array.from(document.querySelectorAll('.save-all-project h3'),el=>el.textContent)");
    const cancel=()=>evaluate("document.querySelector('dialog').requestClose()");
    const opened=()=>evaluate("!!document.querySelector('dialog[open]')");
    const actionColor=()=>evaluate("getComputedStyle(document.querySelector('footer .agent-primary')).backgroundColor");

    assert.deepEqual(await titles(),['Alpha','Beta']);
    assert.deepEqual(await paths(),['src/a.ts','src/c.ts','b.ts']);
    assert.deepEqual(await selected(),['true','true','true']);
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('[role=switch]'),el=>el.ariaLabel)"),['Save Alpha/src/a.ts','Save Alpha/src/c.ts','Save Beta/b.ts']);
    assert.equal(await note(),'Save changes to 3 files?');
    const normalColor=await actionColor();
    assert.equal(await evaluate("document.querySelector('.git-dialog-note').getBoundingClientRect().left >= document.querySelector('dialog header strong').getBoundingClientRect().right"),true);
    await click(first);await click(mode+' button:last-child');
    assert.deepEqual(await selected(),['false','true','true']);
    assert.equal(await note(),'Discard unsaved changes to 2 files?');
    assert.equal(await actionColor(),normalColor);
    await click('[aria-label="Discard Beta/b.ts"]');await click('[aria-label="Discard Alpha/src/c.ts"]');
    assert.equal(await note(),'No files selected');
    assert.equal(await evaluate("document.querySelector('footer .agent-primary').disabled"),true);
    await click('[title="Discard src/c.ts"]');
    assert.equal(await note(),'Discard unsaved changes to 1 file?');
    await click(action);
    assert.deepEqual(await paths(),['src/c.ts']);
    assert.equal(await evaluate("saveAllTest.calls.length"),0);
    assert.equal(await evaluate("document.activeElement.textContent"),'Back');
    assert.equal(await actionColor(),normalColor);
    await click(back);assert.deepEqual(await selected(),['false','true','false']);
    await click(action);await cancel();
    assert.equal(await opened(),false);
    assert.equal(await evaluate("saveAllTest.calls.length"),0);

    await evaluate('saveAllTest.render()');assert.equal(await note(),'Save changes to 3 files?');
    await click(first);await click(action);await cancel();
    assert.equal(await opened(),true);
    assert.deepEqual(await evaluate("saveAllTest.calls"),[{mode:'save',ids:['1','2']}]);
    assert.equal(await evaluate("Array.from(document.querySelectorAll('dialog button')).every(el=>el.disabled)"),true);
    await evaluate('saveAllTest.render(["0","2"]);saveAllTest.fail()');
    assert.equal(await evaluate("document.querySelector('[role=alert]').textContent"),'File changed on disk.');
    assert.equal(await note(),'Save changes to 1 file?');
    await click(action);await evaluate('saveAllTest.succeed()');assert.equal(await opened(),false);
    await evaluate('saveAllTest.render()');await click(mode+' button:last-child');await click(action);await click(action);
    assert.deepEqual(await evaluate("saveAllTest.calls.at(-1)"),{mode:'discard',ids:['0','1','2']});
    await evaluate('saveAllTest.succeed()');assert.equal(await opened(),false);
    await evaluate('saveAllTest.render()');await click('button[aria-label="Close"]');assert.equal(await opened(),false);
    console.log('Save All and Discard Changes dialog checks passed.');
  }finally{win.destroy();}
}).then(()=>app.exit(0)).catch(error=>{console.error(error);app.exit(1);});
