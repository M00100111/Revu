import assert from 'node:assert/strict';
import {test} from 'node:test';
import {SessionBranchDrafts,type ChatDraft} from '../src/sessionBranchDrafts';

const draft=(text:string):ChatDraft=>({text,items:[],caret:text.length});

test('consecutive checkouts keep edits per message and restore the original branch draft',()=>{
  const memory=new SessionBranchDrafts();
  memory.slot=3;
  const select=(id:string,leaving:ChatDraft)=>memory.navigate(id,'parent',undefined,true,leaving,draft(id));
  assert.equal(select('a',draft('branch draft')).text,'a');
  assert.equal(select('b',draft('edited a')).text,'b');
  assert.equal(select('a',draft('edited b')).text,'edited a');
  assert.equal(memory.checkout?.returnBranch,3);
  assert.equal(memory.navigate('tip','tip',3,false,draft('edited a'),draft('')).text,'branch draft');
  assert.equal(memory.checkout,undefined);
  assert.equal(select('a',draft('branch draft')).text,'edited a');
  assert.equal(select('b',draft('edited a')).text,'edited b');
  memory.submitted();
  memory.slot=4;
  assert.equal(select('b',draft('')).text,'b','sending consumes the temporary draft');
  assert.equal(memory.checkoutAt([],'parent')?.returnBranch,4);
});

test('changes to model, thinking level and labels preserve checkout while a different conversation ends it',()=>{
  const memory=new SessionBranchDrafts();
  memory.slot=1;
  memory.navigate('original',null,undefined,true,draft(''),draft('original'));
  const entries=['model_change','thinking_level_change','label','message'].map((type,i)=>({
    type,id:String(i),parentId:i?String(i-1):null,timestamp:'2026-01-01T00:00:00Z',
  }));
  assert.equal(memory.checkoutAt(entries,null)?.returnBranch,1);
  assert.equal(memory.checkoutAt(entries,'2')?.returnBranch,1);
  assert.equal(memory.checkoutAt(entries,'3'),undefined);
  assert.equal(memory.checkoutAt(entries,'missing'),undefined);
});
