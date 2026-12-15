const {app}=require('electron');
const assert=require('node:assert/strict');
const {mkdtempSync,mkdirSync,writeFileSync,readFileSync}=require('node:fs');
const {join,resolve}=require('node:path');
const {tmpdir}=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');

const profile=mkdtempSync(join(tmpdir(),'revu-providers-'));
const project=join(profile,'project'),agent=join(profile,'pi-agent');
mkdirSync(project);mkdirSync(agent);
writeFileSync(join(profile,'open-folders.json'),JSON.stringify([project]));
writeFileSync(join(agent,'settings.json'),JSON.stringify({defaultProjectTrust:'never'}));
process.env.PI_OFFLINE='1';
delete process.env.DEEPSEEK_API_KEY;
delete process.env.CLOUDFLARE_API_KEY;
app.setPath('userData',profile);
app.setAppPath(resolve(__dirname,'..'));
app.once('browser-window-created',(_event,win)=>{
  win.show=()=>{};
  win.webContents.setBackgroundThrottling(false);
  win.webContents.once('did-finish-load',async()=>{
    const evaluate=code=>win.webContents.executeJavaScript(code);
    const query=selector=>'document.querySelector('+JSON.stringify(selector)+')';
    async function until(code){
      const deadline=Date.now()+15000;
      do{if(await evaluate('Boolean('+code+')'))return;await delay(50);}while(Date.now()<deadline);
      throw new Error('Timed out waiting for '+code+'\n'+await evaluate('document.body.innerText.slice(-550)'));
    }
    const click=async selector=>{
      const target=query(selector+':enabled');
      await until(target);
      await evaluate(target+'.focus();'+target+'.click()');
    };
    const enter=async(selector,value)=>{
      await until(query(selector));
      await evaluate(`{const input=${query(selector)};input.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event('input',{bubbles:true}));}`);
    };
    const choose=async (name,status='')=>{
      await click('.provider-dialog [aria-label="Provider"]');
      await until(query('.agent-select-search input'));
      assert.equal(await evaluate('document.querySelectorAll(".agent-select-menu [aria-selected=true] .app-icon").length'),0);
      await enter('.agent-select-search input',name);
      const option=query('.agent-select-menu [role="option"]');
      await until(option+'?.querySelector("span").textContent==='+JSON.stringify(name));
      assert.equal(await evaluate(option+'?.querySelector("small")?.textContent??""'),status);
      if(status)assert.ok(await evaluate(option+'.getBoundingClientRect().right-'+option+'.querySelector("small").getBoundingClientRect().right')<12);
      await click('.agent-select-menu [role="option"]');
    };
    const configure='.model-dialog .model-overrides-trigger';
    const primary='.provider-dialog .agent-primary';
    const secret='.provider-dialog input[type="password"]:enabled';
    const text='.provider-dialog input[type="text"]:enabled';
    const saved='.provider-dialog .provider-value';
    try{
      await click('[aria-label="Chat"]');
      await click('.agent-model-control button');
      await click('.configure-models');
      await click(configure);
      await until(query('.provider-dialog[aria-busy="false"]'));
      assert.equal(await evaluate('document.querySelectorAll(".provider-methods button:disabled").length'),3);
      await choose('Cloudflare AI Gateway');
      await enter(secret,'test'+'x'.repeat(180)+'tail');
      await click(primary);
      await enter(text,'draft-account');
      await click('.provider-dialog header button');
      await click(configure);
      await until(query(text)+'?.value==="draft-account"');
      await choose('DeepSeek');
      await enter(secret,'fixture-key');
      await click(primary);
      await until(query(saved)+'?.textContent==="fixt•••-key"');
      assert.equal(await evaluate(query('.provider-dialog input')),null);
      assert.equal(await evaluate(query(saved)+'.getBoundingClientRect().left'),await evaluate(query('.provider-dialog [aria-label="Provider"]')+'.getBoundingClientRect().left'));
      assert.equal(await evaluate('getComputedStyle('+query(saved)+').opacity'),'1');
      assert.equal(JSON.parse(readFileSync(join(agent,'auth.json'),'utf8')).deepseek.key,'fixture-key');
      await choose('Cloudflare AI Gateway','In Progress');
      await until(query(text)+'?.value==="draft-account"');
      await until(query(saved)+'?.textContent==="test"+"•".repeat(180)+"tail"');
      assert.equal(await evaluate(query('.provider-dialog input[type="password"]')),null);
      assert.ok(await evaluate(query(saved)+'.lastElementChild.getBoundingClientRect().right<='+query(saved)+'.getBoundingClientRect().right'));
      await click('.provider-dialog footer button');
      await until(query(secret)+'?.value===""');
      await choose('DeepSeek','Configured');
      await click(primary);
      await until(query(secret)+'?.value===""');
      await enter(secret,'discarded');
      await click('.provider-dialog footer button:nth-child(2)');
      await until(query(saved)+'?.textContent==="fixt•••-key"');
      await click(primary);
      await until(query(secret)+'?.value===""');
      await enter(secret,'replacement');
      assert.equal(JSON.parse(readFileSync(join(agent,'auth.json'),'utf8')).deepseek.key,'fixture-key');
      await click(primary);
      await until(query(saved)+'?.textContent==="repl•••ment"');
      assert.equal(JSON.parse(readFileSync(join(agent,'auth.json'),'utf8')).deepseek.key,'replacement');
      await evaluate('window.confirm=()=>false;void 0');
      await click('.provider-remove');
      assert.equal(JSON.parse(readFileSync(join(agent,'auth.json'),'utf8')).deepseek.key,'replacement');
      await evaluate('window.confirm=()=>true;void 0');
      await click('.provider-remove');
      await until(query(secret));
      assert.equal(JSON.parse(readFileSync(join(agent,'auth.json'),'utf8')).deepseek,undefined);
      console.log('Providers dialog, status alignment, drafts, masked preview, reset, cancellation, save and removal passed.');
      app.exit(0);
    }catch(error){console.error(error);app.exit(1);}
  });
});
require('../dist-electron/main.cjs');
