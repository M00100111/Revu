// Run with Electron. The clipboard stub keeps the desktop clipboard untouched.
const {app,BrowserWindow}=require('electron');
const {buildSync}=require('esbuild');
const assert=require('node:assert/strict');
const {mkdtempSync,readFileSync,writeFileSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join,resolve}=require('node:path');
const {pathToFileURL}=require('node:url');
const {setTimeout:delay}=require('node:timers/promises');

const profile=mkdtempSync(join(tmpdir(),'revu-notification-copy-'));
app.setPath('userData',profile);
app.whenReady().then(async()=>{
  const win=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false}});
  try{
    const html=join(profile,'fixture.html');
    writeFileSync(html,'<!doctype html><html lang="en"><title>Notifications</title><body></body></html>');
    await win.loadFile(html);
    const run=js=>win.webContents.executeJavaScript(js);
    const bundle=buildSync({entryPoints:['tests/fixtures/notificationCenterUi.tsx'],bundle:true,write:false,
      jsx:'automatic',define:{'process.env.NODE_ENV':'"production"','import.meta.url':JSON.stringify(pathToFileURL(resolve('src/Icon.tsx')).href)}});
    await win.webContents.insertCSS(readFileSync('src/styles.css','utf8'));
    await run(bundle.outputFiles[0].text);
    const copy='.notification-item:first-child button[aria-label="Copy notification"]';
    const click=css=>run('document.querySelector('+JSON.stringify(css)+').click()');
    const count=css=>run('document.querySelectorAll('+JSON.stringify(css)+').length');
    const icon=css=>run('getComputedStyle(document.querySelector('+JSON.stringify(css+' .app-icon')+')).maskImage');
    const actions=()=>run('notificationTest.actions');
    assert.equal(await count('.notification-item [aria-label="Copy notification"]'),2);
    assert.equal(await count('.notification-toast button'),4);
    assert.equal(await count('.notification-toast [aria-label="Copy notification"]'),0);
    assert.match(await icon(copy),/notification\/copy\.svg/);
    assert.ok(await run(`[...document.querySelectorAll('.notification-item')].every(row=>{
      const [copy,del]=row.querySelectorAll('.notification-item-actions button');
      const a=copy.getBoundingClientRect(),b=del.getBoundingClientRect();
      return a.right<=b.left && a.top===b.top && a.width>0;
    })`));
    await click(copy);
    assert.deepEqual(await run('notificationTest.copies'),['  First line\r\n第二行\n\n  Details  ']);
    assert.match(await icon('.notification-item [aria-label="Copied"]'),/common\/check\.svg/);
    assert.equal(await count('.notification-item:nth-child(2) [aria-label="Copy notification"]'),1);
    assert.deepEqual(await actions(),[]);
    assert.equal(await count('.notification-item.unread'),1);
    assert.equal(await count('.notification-toast'),2);
    const deadline=Date.now()+4000;
    while(!await count(copy)&&Date.now()<deadline)await delay(30);
    assert.match(await icon(copy),/notification\/copy\.svg/);

    await run('notificationTest.copySucceeds=false');
    await click('.notification-item:nth-child(2) [aria-label="Copy notification"]');
    assert.match(await icon('.notification-item [title="Copy failed. Try again."]'),/notification\/copy\.svg/);
    assert.equal(await count('.notification-item [aria-label="Copied"]'),0);
    assert.deepEqual(await actions(),[]);
    await click('.notification-item button[aria-label="Delete notification"]');
    await click('.notification-item-body');
    await click('.notification-toast button[aria-label="Dismiss notification"]');
    assert.deepEqual(await actions(),['delete first','activate first','dismiss first']);
    console.log('Notification copy checks passed.');
  }finally{win.destroy();}
}).then(()=>app.exit(0)).catch(error=>{console.error(error);app.exit(1);});
