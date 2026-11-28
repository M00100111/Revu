import assert from 'node:assert/strict';
import {test} from 'node:test';
import {conflictCitation,diffCitation,findCitedChunk} from '../shared/chunkCitation';
import {conflictEdit,conflictReview,updateConflictReview} from '../shared/gitConflicts';
import {parsePatch} from '../shared/review';

test('diff citations use each side’s own line numbers and preserve the original rejected change',()=>{
  const before='header\r\nold\r\nend\r\n';
  const after='prefix\r\nheader\r\nnew\r\nsecond\r\nend\r\n';
  const [add,modify]=parsePatch('@@ -0,0 +1 @@\n@@ -2 +3,2 @@',before,after);
  const added=diffCitation('file','text',before,after,add);
  assert.deepEqual(added.before,{text:'',startLine:1,lineCount:0});
  assert.deepEqual(added.after,{text:'prefix\r\n',startLine:1,lineCount:1});
  const rejected={...modify,end:modify.start+modify.oldText.length,decision:'rejected' as const};
  const restored=after.replace(modify.newText,modify.oldText);
  const snapshot=diffCitation('file','text',before,restored,rejected);
  assert.deepEqual(snapshot.before,{text:'old\r\n',startLine:2,lineCount:1});
  assert.deepEqual(snapshot.after,{text:'new\r\nsecond\r\n',startLine:3,lineCount:2});
  assert.deepEqual([snapshot.startLine,snapshot.endLine,snapshot.reviewState],[3,4,'rejected']);
  const [remove]=parsePatch('@@ -2,2 +1,0 @@',before,'header\r\n');
  const deletion=diffCitation('file','text',before,'header\r\n',remove);
  assert.deepEqual([deletion.startLine,deletion.endLine,deletion.after.lineCount],[2,3,0]);
});

test('Go to finds an edited block at its new line and avoids guessing between duplicate chunks',()=>{
  const old='old\nmiddle\nold\n', working='new\nmiddle\nnew\n';
  const [first,last]=parsePatch('@@ -1 +1 @@\n@@ -3 +3 @@',old,working);
  const snapshot=diffCitation('file','text',old,working,last);
  assert.equal(findCitedChunk(snapshot,old,working,[first,last]),last);
  const changed={...last,newText:'other\n'};
  assert.equal(findCitedChunk(snapshot,old,working,[changed]),undefined);
  const [shifted]=parsePatch('@@ -3 +4 @@',old,'p\n'+working);
  assert.equal(findCitedChunk(snapshot,old,'p\n'+working,[shifted]),shifted);
  assert.equal(findCitedChunk(snapshot,old,working,[first]),undefined);
  assert.equal(findCitedChunk(snapshot,old,working,[first,{...first,id:'copy'}]),undefined);
});

test('conflict citations retain original labels, optional Base and the actual saved result range',()=>{
  const original='intro\r\n<<<<<<< HEAD\r\na\r\n||||||| base-id\r\nb\r\n=======\r\nc\r\n>>>>>>> topic\r\nafter\r\n';
  const review=conflictReview(original),block=review.blocks[0];
  const pending=conflictCitation('file','text',original,block);
  assert.deepEqual([pending.startLine,pending.endLine],[2,8]);
  assert.deepEqual(pending.current,{label:'HEAD',text:'a\r\n'});
  assert.deepEqual(pending.base,{label:'base-id',text:'b\r\n'});
  assert.deepEqual(pending.incoming,{label:'topic',text:'c\r\n'});
  const resolved=conflictEdit(review,block,'Both')!.review;
  const record=resolved.records[0],result='local edit\r\n';
  const saved=updateConflictReview(resolved,'intro\r\n'+result+'after\r\n',[
    {rangeOffset:record.start,rangeLength:record.end-record.start,text:result},
  ]);
  const final=conflictCitation('file','text',saved.text,saved.records[0]);
  assert.deepEqual([final.startLine,final.endLine,final.choice,final.result],[2,2,'both',result]);
  assert.deepEqual([final.current,final.base,final.incoming],[pending.current,pending.base,pending.incoming]);
  assert.equal('result' in pending,false);
  const emptyReview=conflictReview('<<<<<<< HEAD\n=======\nother\n>>>>>>> topic');
  const empty=conflictEdit(emptyReview,emptyReview.blocks[0],'Current')!.review;
  const emptySnapshot=conflictCitation('file','text',empty.text,empty.records[0]);
  assert.deepEqual([emptySnapshot.startLine,emptySnapshot.endLine,emptySnapshot.result],[1,1,'']);
  assert.equal('base' in emptySnapshot,false);
});
