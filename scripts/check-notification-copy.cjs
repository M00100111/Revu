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
    await win.webContents.insertCSS(readFileSync('src/GitHubReviewActions.css','utf8'));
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
    const messages=['One line','A long notification that wraps over several lines. '.repeat(4)];
    for(const levels of [['info','warning'],['warning','info']]){
      const rows=messages.map((message,i)=>({message,level:levels[i],id:String(i),createdAt:42,count:1,read:false,toast:false}));
      await run('notificationTest.render('+JSON.stringify(rows)+')');
      const metrics=await run(`[...document.querySelectorAll('.notification-item')].map(item=>{
        const top=item.getBoundingClientRect().top;
        const center=el=>{const r=el.getBoundingClientRect();return r.top+r.height/2-top;};
        const body=item.querySelector('p'),r=body.getBoundingClientRect();
        return {lines:Math.round(r.height/parseFloat(getComputedStyle(body).lineHeight)),bodyTop:r.top-top,
          time:center(item.querySelector('time')),icons:[...item.querySelectorAll('.notification-item-actions .app-icon')].map(center)};
      })`);
      assert.equal(metrics.length,2);
      assert.equal(metrics[0].lines,1);
      assert.ok(metrics[1].lines>1);
      assert.ok(Math.abs(metrics[0].time-metrics[1].time)<=1,'Timestamp height stays fixed when the body wraps');
      assert.ok(Math.abs(metrics[0].bodyTop-metrics[1].bodyTop)<=1,'Body starts at the same height');
      for(const row of metrics){
        assert.equal(row.icons.length,2);
        assert.ok(row.icons.every(y=>Math.abs(y-row.time)<=1),'Both action icons align with the timestamp');
      }
    }
    const push={id:'push',message:'Push succeeded.',level:'info',createdAt:Date.now(),count:1,read:false,toast:true,compare:null};
    await run('notificationTest.render('+JSON.stringify([push])+')');
    assert.equal(await count('.notification-compare'),0);
    push.compare={key:'push-id',url:'https://github.com/test/repo/compare/main...feature'};
    await run('notificationTest.render('+JSON.stringify([push])+')');
    for(const selector of ['.notification-item','.notification-toast']){
      const button=selector+' .notification-compare button';
      assert.equal(await count(button),1);
      assert.equal(await run(`document.querySelector('${button}').innerText`),'Compare & pull request');
      assert.ok(await run(`document.querySelector('${button}').getBoundingClientRect().top >=
        document.querySelector('${selector} p').getBoundingClientRect().bottom`));
      await click(button);
    }
    await click('.notification-item-body');
    assert.deepEqual((await actions()).slice(-3),['compare push','compare push','activate push']);
    console.log('Notification copy, alignment and compare action checks passed.');
  }finally{win.destroy();}
}).then(()=>app.exit(0)).catch(error=>{console.error(error);app.exit(1);});
