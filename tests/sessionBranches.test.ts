import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {PiSessionEntry} from '../shared/piTypes';
import {sessionBranches} from '../shared/sessionBranches';

const entry=(id:string,parentId:string|null,type='message'):PiSessionEntry=>({id,parentId,type,timestamp:'2026-01-01T00:00:00Z'});
const tips=(...ids:string[])=>ids.map((tipId,i)=>({number:i+1,tipId}));

test('an empty session or an unknown selection has no current branch',()=>{
  assert.deepEqual(sessionBranches([],null),{branches:[],current:null});
  const entries=[entry('a',null),entry('b','a')];
  assert.deepEqual(sessionBranches(entries,null),{branches:tips('b'),current:null});
  assert.deepEqual(sessionBranches(entries,'missing'),{branches:tips('b'),current:null});
  for(const id of ['a','b'])assert.deepEqual(sessionBranches(entries,id),{branches:tips('b'),current:1});
});

test('the first continuation keeps its number and later forks use the next number anywhere in the tree',()=>{
  const entries:PiSessionEntry[]=[];
  const append=(id:string,parent:string|null,expected:string[],current:number)=>{
    entries.push(entry(id,parent));
    assert.deepEqual(sessionBranches(entries,id),{branches:tips(...expected),current});
  };
  append('root',null,['root'],1);
  append('a','root',['a'],1);
  append('b','root',['a','b'],2);
  append('c','b',['a','c'],2);
  append('d','b',['a','c','d'],3);
  append('e','root',['a','c','d','e'],4);
  append('f','a',['f','c','d','e'],1);
  append('g','a',['f','c','d','e','g'],5);
});

test('historical nodes identify a branch only if all continuations lead to one tip',()=>{
  const entries=[entry('root',null),entry('left','root'),entry('nested','left'),entry('one','nested'),
    entry('right','root'),entry('last','right'),entry('two','nested')];
  const expected=tips('one','last','two');
  for(const [id,current] of [['root',null],['left',null],['nested',null],['one',1],['right',2],['two',3]] as const){
    assert.deepEqual(sessionBranches(entries,id),{branches:expected,current});
  }
});

test('roots are siblings, including an orphan, and only parentId and append order determine branch identity',()=>{
  const entries=[entry('root',null),entry('model','root','model_change'),entry('other',null),entry('lost','absent'),
    {...entry('summary','root','branch_summary'),fromId:'other',timestamp:'2000-01-01T00:00:00Z'},entry('answer','summary')];
  const expected=tips('model','other','lost','answer');
  assert.deepEqual(sessionBranches(entries,'summary'),{branches:expected,current:4});
  assert.deepEqual(sessionBranches(entries,'root'),{branches:expected,current:null});
  assert.deepEqual(sessionBranches(entries,'other'),{branches:expected,current:2});
});
