import assert from 'node:assert/strict';
import {test} from 'node:test';
import {conflictEdit,conflictItems,conflictReview,parseConflictBlocks,updateConflictReview} from '../shared/gitConflicts';

const standard='<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> feature/login\n';
const diff3='<<<<<<< HEAD\nshared\nleft\n||||||| base SHA\nbase\n=======\nshared\nright\n>>>>>>> topic\n';
test('conflict parsing preserves diff3 labels, empty sides, CRLF, alternate marker width and adjacent blocks',()=>{
  const first=diff3.replaceAll('\n','\r\n');
  const second='<<<<<<<<< Local\r\n=========\r\naddition\r\n>>>>>>>>> Release';
  const text='start\r\n'+first+second;
  const blocks=parseConflictBlocks(text);
  assert.equal(blocks.length,2);
  assert.equal(blocks[0].original,first);
  assert.equal(blocks[0].current.label,'HEAD');
  assert.equal(blocks[0].base?.label,'base SHA');
  assert.equal(blocks[0].base?.text,'base\r\n');
  assert.equal(blocks[0].incoming.label,'topic');
  assert.equal(blocks[1].current.text,'');
  assert.equal(blocks[1].incoming.text,'addition\r\n');
  assert.equal(blocks[1].end,text.length);
  for(const invalid of ['  '+standard,standard.replace('=======','======'),standard.replace('=======','======= extra'),
    standard.replace('=======','=======\n||||||| misplaced'),standard.replace('>>>>>>>',' >>>>>>>')]){
    assert.deepEqual(parseConflictBlocks(invalid),[]);
  }
});

test('both preserves side order and duplicates; manual changes remain inside Undo and other resolutions survive',()=>{
  const start=conflictReview('prefix\n'+diff3+'middle\n'+standard+'end\n');
  const both=conflictEdit(start,start.blocks[0],'Both')!.review;
  assert.equal(both.records.length,1);
  assert.equal(both.text,'prefix\nshared\nleft\nshared\nright\nmiddle\n'+standard+'end\n');
  const incoming=conflictEdit(both,both.blocks[0],'Incoming')!.review;
  const a=incoming.text.indexOf('left');
  const after=incoming.text.replace('left','manually changed');
  const edits=updateConflictReview(incoming,after,[{rangeOffset:a,rangeLength:4,text:'manually changed'}]);
  const outside=updateConflictReview(edits,'intro\n'+edits.text,[{rangeOffset:0,rangeLength:0,text:'intro\n'}]);
  const undo=conflictEdit(outside,outside.records[0],'Undo')!.review;
  assert.equal(undo.text,'intro\nprefix\n'+diff3+'middle\ntheirs\nend\n');
  assert.equal(undo.blocks.length,1);
  assert.equal(undo.records[0].choice,'Incoming');
  assert.equal(conflictEdit(undo,undo.records[0],'Undo')?.review.text,'intro\n'+start.text);
});

test('empty adjacent resolutions undo independently in source order',()=>{
  const first='<<<<<<< HEAD\n=======\na\n>>>>>>> one\n';
  const second='<<<<<<< HEAD\n=======\nb\n>>>>>>> two\n';
  for(const order of [[0,1],[1,0]]){
    const full=conflictReview(first+second);
    const step=conflictEdit(full,full.blocks[order[0]],'Current')!.review;
    const empty=conflictEdit(step,step.blocks[0],'Current')!.review;
    assert.equal(empty.text,'');
    assert.deepEqual(conflictItems(empty).map(i=>'choice' in i?i.original.incoming.label:null),['one','two']);
    const typed=updateConflictReview(empty,'mine',[{rangeOffset:0,rangeLength:0,text:'mine'}]);
    assert.deepEqual(typed.records.map(r=>[r.start,r.end]),[[0,4],[4,4]]);
    const restoreSecond=conflictEdit(typed,typed.records[1],'Undo')!.review;
    assert.equal(restoreSecond.text,'mine'+second);
    const revert=conflictEdit(empty,empty.records[order[1]],'Undo')!.review;
    assert.equal(conflictEdit(revert,revert.records[0],'Undo')!.review.text,first+second);
  }
});

test('manual removal makes no Resolved record and ordinary text Undo rediscovers the original pending block',()=>{
  const start=conflictReview(standard);
  const manual=updateConflictReview(start,'mine\n',[{rangeOffset:0,rangeLength:standard.length,text:'mine\n'}]);
  assert.deepEqual(conflictItems(manual),[]);
  const chosen=conflictEdit(start,start.blocks[0],'Current')!.review;
  const undone=updateConflictReview(chosen,standard,[{rangeOffset:0,rangeLength:chosen.text.length,text:standard}]);
  assert.equal(undone.records.length,0);
  assert.equal(undone.blocks[0].original,standard);
});

test('cross-boundary edits retain separate Undo anchors without restoring unrelated deleted lines',()=>{
  const initial=conflictReview('prefix\n'+standard+'middle\n'+diff3+'tail\n');
  const one=conflictEdit(initial,initial.blocks[0],'Current')!.review;
  const both=conflictEdit(one,one.blocks[0],'Incoming')!.review;
  const a=both.records[0].start+1,b=both.records[1].start+3;
  const changed=updateConflictReview(both,both.text.slice(0,a)+'X'+both.text.slice(b),[
    {rangeOffset:a,rangeLength:b-a,text:'X'},
  ]);
  const restoreOne=conflictEdit(changed,changed.records[0],'Undo')!.review;
  assert.equal(restoreOne.text,'prefix\n'+standard+'red\nright\ntail\n');
  assert.equal(conflictEdit(restoreOne,restoreOne.records[0],'Undo')!.review.text,'prefix\n'+standard+diff3+'tail\n');
  const replaced=updateConflictReview(both,'replacement\n',[{rangeOffset:0,rangeLength:both.text.length,text:'replacement\n'}]);
  assert.equal(replaced.records.length,2);
  const last=conflictEdit(replaced,replaced.records[1],'Undo')!.review;
  assert.equal(conflictEdit(last,last.records[0],'Undo')!.review.text,'replacement\n'+standard+diff3);
});
