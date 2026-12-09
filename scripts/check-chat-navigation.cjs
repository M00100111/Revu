// Run with Electron via scripts/check-panel-windows.cjs --chat-navigation after building Revu.
const assert=require('node:assert/strict');

exports.messages=()=>{
  const reply=(text,timestamp)=>({role:'assistant',content:[{type:'text',text}],timestamp});
  // Each reply is taller than the viewport, including the final reply. The
  // leading assistant-only run must never be a keyboard navigation target.
  const messages=[reply('Earlier assistant context.\n\n'.repeat(60),1)];
  for(let i=0;i<3;i++)messages.push({role:'user',content:'User question '+(i+1),timestamp:2+i*2},
    reply(('Answer paragraph for question '+(i+1)+'.\n\n').repeat(60),3+i*2));
  return messages;
};

exports.check=async({main,evaluate,until,has,click,panelWindow,stream})=>{
  let win=main;
  const read=code=>evaluate(win,code);
  const frame=()=>read('return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));');
  const key=async(keyCode,modifiers=['control'])=>{
    win.webContents.sendInputEvent({type:'keyDown',keyCode,modifiers});
    win.webContents.sendInputEvent({type:'keyUp',keyCode,modifiers});
    await frame();
  };
  const scroll=()=>read("return document.querySelector('.agent-chat-body').scrollTop;");
  const distanceToBottom=()=>read("const body=document.querySelector('.agent-chat-body');return body.scrollHeight-body.clientHeight-body.scrollTop;");
  const bottom=async()=>{
    await read("const body=document.querySelector('.agent-chat-body');body.scrollTop=body.scrollHeight;");
    await until(async()=>(await distanceToBottom())<2,'end of conversation');
    await frame();
  };
  const atBubble=async index=>{
    await until(()=>read(`const body=document.querySelector('.agent-chat-body'),bubble=body.querySelectorAll('.agent-user-bubble')[${index}];
      return !!bubble&&Math.abs(bubble.getBoundingClientRect().top-body.getBoundingClientRect().top-12)<3;`),'user bubble '+(index+1)+' at viewport top');
  };
  const go=async(keyCode,index)=>{await key(keyCode);await atBubble(index);};
  const setDraft=text=>read(`const edit=document.querySelector('.citation-composer'),selection=getSelection(),range=document.createRange();
    edit.focus();range.selectNodeContents(edit);selection.removeAllRanges();selection.addRange(range);
    document.execCommand('insertText',false,${JSON.stringify(text)});`);
  const caret=()=>read("const edit=document.querySelector('.citation-composer'),s=getSelection();return [document.activeElement===edit,edit.textContent,s.anchorOffset,s.focusOffset];");
  win.focus();
  await until(()=>read('return document.hasFocus();'),'focused Chat window');
  await bottom();
  await setDraft('Keep this draft');
  await read("const e=document.querySelector('.citation-composer');getSelection().collapse(e.firstChild,5);");
  const initialCaret=await caret();
  assert.deepEqual(initialCaret,[true,'Keep this draft',5,5]);
  await bottom();
  await key('Down');assert.ok((await distanceToBottom())<2,'down from bottom stays there');
  await go('Up',2);await go('Up',1);await go('Up',0);
  await go('Up',0); // no wrap and no jump to the assistant-only introduction
  await go('Down',1);await go('Down',2);await go('Down',2);
  assert.deepEqual(await caret(),initialCaret,'jumping preserves the draft, selection, and composer focus');

  await go('Up',1);
  for(const [prefix,menu] of [['/','.agent-command-menu'],['@','.chat-path-options']]){
    await setDraft(prefix);
    await until(()=>read(`return document.querySelectorAll('${menu} [role="option"]').length>=2;`),'multiple '+prefix+' choices');
    const selected=()=>read(`return document.querySelector('${menu} [aria-selected="true"]')?.textContent;`);
    const before=await selected(),position=await scroll();
    assert.ok(before,'one candidate is selected');
    for(const direction of ['Up','Down']){
      await key(direction);
      assert.equal(await selected(),before,'Ctrl+'+direction+' leaves '+prefix+' selection alone');
      assert.equal(await scroll(),position,'Ctrl+'+direction+' leaves transcript alone in '+prefix+' menu');
    }
    await key('Down',[]);assert.notEqual(await selected(),before,'unmodified Down still selects candidates');
    await key('Escape',[]);
  }

  await setDraft('Keep this while reading');
  await bottom();await go('Up',2);await go('Up',1);
  for(const mark of ['first streaming delta','second streaming delta']){
    stream('\n\n'+mark);
    await until(()=>read(`return document.querySelector('.agent-chat-body').textContent.includes(${JSON.stringify(mark)});`),'new streamed text');
    await frame();await atBubble(1);
  }
  const wheel=await read("const body=document.querySelector('.agent-chat-body'),r=body.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,deltaX:0,deltaY:body.scrollHeight};");
  const debuggerClient=win.webContents.debugger;debuggerClient.attach();
  try{
    await debuggerClient.sendCommand('Input.dispatchMouseEvent',{type:'mouseWheel',...wheel});
    await until(async()=>(await distanceToBottom())<2,'scrolling to the bottom with the mouse wheel');
  }finally{debuggerClient.detach();}
  stream('\n\n'+'A new streamed paragraph.\n\n'.repeat(35)+'stream finished');
  await until(()=>read("return document.querySelector('.agent-chat-body').textContent.includes('stream finished');"),'final streamed delta');
  await until(async()=>(await distanceToBottom())<2,'streaming follows again after returning to bottom');

  // A focused code editor outside Chat must keep its native key handling.
  if(!await has(main,'.tree-row[title="sample.txt"]'))await click(main,'[aria-label="File"]');
  await until(()=>has(main,'.tree-row[title="sample.txt"]'),'file in explorer');
  await click(main,'.tree-row[title="sample.txt"]');
  await until(()=>has(main,'.monaco-editor .view-lines'),'open code editor');
  await read("const edit=document.querySelector('.monaco-editor .native-edit-context,.monaco-editor textarea.inputarea');edit.focus();");
  assert.equal(await read("return !!document.activeElement.closest('.monaco-editor');"),true);
  await bottom();await key('Up');
  assert.ok((await distanceToBottom())<2,'editor shortcut does not scroll Chat');
  assert.equal(await read("return !!document.activeElement.closest('.monaco-editor');"),true);

  await click(main,'[title="Separate Chat window"]');
  await until(()=>panelWindow('Chat')?.isVisible(),'separate Chat window');
  win=panelWindow('Chat');win.focus();
  await until(()=>has(win,'.citation-composer'),'detached Chat is ready');
  await read("document.querySelector('.citation-composer').focus();");
  await bottom();await go('Up',2);await go('Up',1);
  win.close();await until(()=>win.isDestroyed(),'rejoined Chat window');
  win=main;win.focus();
  await until(()=>has(win,'.citation-composer'),'Chat is docked again');
  await read("document.querySelector('.citation-composer').focus();");
  await bottom();await go('Up',2);
  await read("document.querySelector('.agent-run-rail [aria-label^=\"Go to run\"]').focus({preventScroll:true});");
  await go('Up',1);
  assert.equal(await read("return !!document.activeElement.closest('.agent-run-rail');"),true,'navigation preserves focus on a Chat control');
};
