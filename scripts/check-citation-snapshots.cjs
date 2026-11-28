const assert = require('node:assert/strict');
const {setTimeout: delay} = require('node:timers/promises');

module.exports = async function checkCitationSnapshots({loadChat,web,evaluate,clearDraft}) {
  const {bindCitation,expandCitations} = await import('./pi-cite-runtime.mjs');
  const path = 'some dir/a.ts';
  const raw = '@'+JSON.stringify(path)+'#L2';
  const text = Array(4).fill(raw).join(' ');
  const at = index => ({path,language:'typescript',startLine:2,endLine:2,offset:index*(raw.length+1)});
  const diff = {customType:'cite_diff',kind:'modify',reviewState:'accepted',
    before:{text:'old line',startLine:2,lineCount:1},after:{text:'first edit',startLine:2,lineCount:1}};
  const items = [
    {...at(0),text:'selected at the time',startColumn:1,endColumn:21},
    {...at(1),...diff},
    {...at(2),customType:'cite_conflict',current:{label:'HEAD',text:'our code'},
      base:{label:'common ancestor',text:'base code'},incoming:{label:'topic',text:'their code'},
      choice:'incoming',result:'edited after resolving'},
    {...at(3),...diff,reviewState:'rejected',after:{text:'rejected edit',startLine:2,lineCount:1}},
  ];
  const user = {role:'user',content:[{type:'text',text}],timestamp:Date.now()};
  const input = {deliveryId:'ui-mixed',text,selections:items};
  bindCitation(user,input);
  await loadChat(false,expandCitations([user]));
  const bubble = '.agent-user-bubble .cite-chip';
  const composer = '.citation-composer';
  async function until(code,label) {
    for (let i=0;i<100;i++) {if (await evaluate(code)) return;await delay(30);}
    throw new Error('Timed out waiting for '+label);
  }
  const kinds = ['cite','cite_diff','cite_conflict','cite_diff'];
  await until('return document.querySelectorAll(".agent-user-bubble .cite-chip").length===4','restored mixed citations');
  assert.deepEqual(await evaluate(`return [...document.querySelectorAll('${bubble}')].map(chip=>chip.dataset.citationKind)`),kinds);
  const press = (index,name) => web.executeJavaScript(`document.querySelectorAll('${bubble}')[${index}].querySelector('[aria-label="${name}"]').click()`,true);
  for (const [i,expected] of [[0,'selected at the time'],[1,'first edit'],[2,'edited after resolving'],[3,'rejected edit']]) {
    await press(i,'View snapshot');
    await until(`return document.querySelector('.citation-preview')?.textContent.includes(${JSON.stringify(expected)})`,'snapshot '+expected);
    if (i===2) assert.deepEqual(await evaluate("return [...document.querySelectorAll('.citation-preview [data-side]')].map(node=>node.dataset.side)"),
      ['current','base','incoming','result']);
  }
  // Exercise Chromium's native clipboard when it is empty. Never overwrite
  // an existing clipboard to run this test.
  const {clipboard} = require('electron');
  if (!(await clipboard.read()).some(item=>item.types.length)) {
    try {
      await press(1,'Copy reference');
      assert.ok(await clipboard.readText()===raw,'native plain text contains the position reference');
      await evaluate(`document.querySelector('${composer}').focus()`);
      web.paste();
      await until(`return !!document.querySelector('${composer} [data-citation-kind="cite_diff"]')`,'native structured paste');
      await clearDraft();
      console.log('Native clipboard round trip passed.');
    } finally {
      if (await clipboard.readText()===raw) clipboard.clear();
    }
  }
  // Drive the remaining copies with ClipboardEvent to reuse all four transfers
  // in another chat without modifying the system clipboard.
  await evaluate(`
    window.savedTransfers=[];
    const execute=document.execCommand.bind(document);
    document.execCommand=(name,...args)=>{
      if(name!=='copy')return execute(name,...args);
      const clipboardData=new DataTransfer();
      const handled=!document.dispatchEvent(new ClipboardEvent('copy',{bubbles:true,cancelable:true,clipboardData}));
      window.savedTransfers.push(clipboardData);
      return handled;
    };
  `);
  for (let i=0;i<items.length;i++) await press(i,'Copy reference');
  assert.deepEqual(await evaluate("return savedTransfers.map(data=>data.getData('text/plain'))"),Array(4).fill(raw));
  await evaluate("document.querySelector('#other-chat').click()");
  await until("return document.querySelector('.agent-project-trigger')?.textContent.includes('Test2')",'other project chat');
  await clearDraft();
  const draftChips = composer+' .cite-chip';
  for (let i=0;i<items.length;i++) {
    await evaluate(`const edit=document.querySelector('${composer}');edit.focus();
      const range=document.createRange();range.selectNodeContents(edit);range.collapse(false);
      getSelection().removeAllRanges();getSelection().addRange(range);
      edit.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:savedTransfers[${i}]}));`);
    await until(`return document.querySelectorAll('${draftChips}').length===${i+1}`,'pasted citation '+i);
  }
  assert.deepEqual(await evaluate(`return [...document.querySelectorAll('${draftChips}')].map(chip=>chip.dataset.citationKind)`),kinds);
  const transfer = await evaluate(`
    const edit=document.querySelector('${composer}');edit.focus();const range=document.createRange();range.selectNodeContents(edit);
    getSelection().removeAllRanges();getSelection().addRange(range);
    const data=new DataTransfer();edit.dispatchEvent(new ClipboardEvent('copy',{bubbles:true,cancelable:true,clipboardData:data}));
    return JSON.parse(data.getData('application/x-revu-citations+json'));`);
  assert.deepEqual(transfer.items.map(item=>item.path),Array(4).fill('D:/work/Test1/'+path));
  assert.equal(transfer.items[0].text,items[0].text);
  assert.deepEqual(transfer.items[1].after,diff.after);
  assert.equal(transfer.items[2].result,items[2].result);
  assert.deepEqual(transfer.items[3].after,items[3].after);
  // A plain-text round trip deliberately yields a location reference.
  await clearDraft();
  await evaluate(`const data=new DataTransfer();data.setData('text/plain',savedTransfers[1].getData('text/plain'));
    document.querySelector('${composer}').dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));`);
  await until(`return document.querySelector('${draftChips}')?.dataset.citationKind==='cite'`,'plain location reference');
};
