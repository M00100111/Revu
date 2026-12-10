// Run with Electron after building Revu. Exercise the production renderer and IPC in a temporary profile.
const {app}=require('electron');
const assert=require('node:assert/strict');
const {mkdtempSync,mkdirSync,readFileSync,writeFileSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {resolve,join}=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');

const profile=mkdtempSync(join(tmpdir(),'revu-settings-ui-'));
const agentDir=join(profile,'pi-agent'),file=join(agentDir,'settings.json');
mkdirSync(agentDir);writeFileSync(file,JSON.stringify({theme:'light'}));
app.setPath('userData',profile);app.setAppPath(resolve('.'));
app.once('browser-window-created',(_event,win)=>{
  win.webContents.once('did-finish-load',async()=>{
    const run=code=>win.webContents.executeJavaScript(code);
    async function waitFor(code){
      const deadline=Date.now()+10000;
      do{if(await run('Boolean('+code+')'))return;await delay(50);}while(Date.now()<deadline);
      throw new Error('Timed out waiting for '+code+'\n'+await run('document.body.innerText.slice(-800)'));
    }
    try{
      await waitFor('document.querySelector(\'button[aria-label="Settings"]\')');
      await run('document.querySelector(\'button[aria-label="Settings"]\').click()');
      const chat='[...document.querySelectorAll(".settings-categories button")].find(b=>b.textContent==="Chat")';
      await waitFor(chat);await run(chat+'.click()');
      const section='document.querySelector(\'section[aria-label="Pi settings"]\')';
      await waitFor(section+'?.querySelectorAll(".setting-row").length===14');
      assert.equal(await run(section+'.previousElementSibling.querySelector("h2").textContent'),'Input toolbar');
      const rows=[
        ['Auto-resize images','True','False'],['Block images','False','True'],['Skill commands','True','False'],
        ['Steering mode','one-at-a-time','all'],['Follow-up mode','one-at-a-time','all'],
        ['Transport','auto','websocket-cached'],['HTTP idle timeout','5 min','disabled'],['Cache warming','streaming','idle'],
        ['Mermaid diagrams','streaming','final'],['Cache miss notices','True','False'],
        ['Default project trust','Ask','Never trust'],['Double-escape action','tree','fork'],['Tree filter mode','default','user-only'],
      ];
      for(const [name,initial,target] of rows){
        const group=section+'.querySelector('+JSON.stringify('[role="group"][aria-label="'+name+'"]')+')';
        const selected=group+'.querySelector(\'[aria-pressed="true"]\').textContent';
        assert.equal(await run(selected),initial);
        await run('[...'+group+'.querySelectorAll("button")].find(b=>b.textContent==='+JSON.stringify(target)+').click()');
        await waitFor(selected+'==='+JSON.stringify(target)+'&&!'+group+'.querySelector("button").disabled');
      }
      await run('[...'+section+'.querySelectorAll("button")].find(b=>b.textContent==="Configure").click()');
      const warning='document.querySelector(\'dialog[aria-label="Warnings"] [aria-label="Anthropic extra usage"]\')';
      await waitFor(warning);
      assert.equal(await run(warning+'.querySelector(\'[aria-pressed="true"]\').textContent'),'True');
      await run(warning+'.querySelector("button").click()');
      await waitFor(warning+'.querySelector(\'[aria-pressed="true"]\').textContent==="False"');
      assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),{
        theme:'light',images:{autoResize:false,blockImages:true},enableSkillCommands:false,steeringMode:'all',followUpMode:'all',
        transport:'websocket-cached',httpIdleTimeoutMs:0,cacheWarming:'idle',markdown:{mermaid:'final'},showCacheMissNotices:false,
        defaultProjectTrust:'never',doubleEscapeAction:'fork',treeFilterMode:'user-only',warnings:{anthropicExtraUsage:false},
      });
      const saved=await run('window.revu.agent.getPiChatSettings()');
      assert.deepEqual(saved.value,{autoResizeImages:false,blockImages:true,enableSkillCommands:false,steeringMode:'all',followUpMode:'all',
        transport:'websocket-cached',httpIdleTimeoutMs:0,cacheWarming:'idle',mermaid:'final',showCacheMissNotices:false,
        defaultProjectTrust:'never',doubleEscapeAction:'fork',treeFilterMode:'user-only',anthropicExtraUsage:false});
      console.log('Chat settings and warning dialog passed UI, IPC and persistence checks.');app.exit(0);
    }catch(error){console.error(error);app.exit(1);}
  });
});
require('../dist-electron/main.cjs');
