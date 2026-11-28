import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {referenceText,type DiffSnapshot,type ConflictSnapshot} from '../shared/citations';
import {pastedCitationDraft,replaceDraftRange} from '../src/citationDraft';
import {CitationBubble} from '../src/CitationView';
import {CitationCode} from '../src/CitationCode';

const diff:DiffSnapshot={customType:'cite_diff',path:'src/app.ts',language:'typescript',kind:'modify',reviewState:'rejected',
  startLine:42,endLine:43,before:{text:'before\n',startLine:42,lineCount:1},after:{text:'after\nsecond\n',startLine:42,lineCount:2}};
const conflict:ConflictSnapshot={customType:'cite_conflict',path:diff.path,language:'typescript',startLine:42,endLine:43,
  current:{text:'ours\n',label:'HEAD'},incoming:{text:'theirs\n',label:'topic'},base:{text:'original\n',label:'ancestor'},
  choice:'incoming',result:'edited resolution\n'};
const token=referenceText(diff.path,diff);

test('structured copy rebases paths per occurrence across project chats; plain paste removes replaced snapshots',()=>{
  const clip={version:1 as const,sourceRoot:'D:\\first',text:token+' vs '+token,
    items:[{...diff,offset:0},{...conflict,offset:token.length+4}]};
  const result=pastedCitationDraft(clip,'D:\\other');
  const absolute=referenceText('D:/first/src/app.ts',diff);
  assert.equal(result.text,absolute+' vs '+absolute);
  assert.equal(result.items[1].offset,absolute.length+4);
  assert.deepEqual(result.items.map(item=>item.customType),['cite_diff','cite_conflict']);
  const same=pastedCitationDraft(clip,'D:\\first');
  assert.deepEqual(same,{text:clip.text,items:clip.items});
  const replaced=replaceDraftRange(clip.items,0,token.length,token,[{...conflict,offset:0}]);
  assert.deepEqual(replaced,[{...conflict,offset:0},clip.items[1]]);
  assert.deepEqual(replaceDraftRange(clip.items,0,token.length,token,[]),[clip.items[1]]);
});

test('Git citations render separate badges at identical locations and display immutable sides and choices',()=>{
  const markup=renderToStaticMarkup(createElement(CitationBubble,{text:token+' '+token,epoch:'e',onGoto(){},onCopy(){},
    selections:[{...diff,offset:0},{...conflict,offset:token.length+1}]}));
  assert.match(markup,/data-citation-kind="cite_diff"/);
  assert.match(markup,/data-citation-kind="cite_conflict"/);
  const labels=markup.replace(/<[^>]+>/g,'');
  assert.match(labels,/M app\.ts:42–43 \+2 −1/);assert.match(labels,/C app\.ts:42–43 · Incoming/);
  const changes=renderToStaticMarkup(createElement(CitationCode,{snapshot:diff}));
  assert.match(changes,/src\/app\.ts/);assert.match(changes,/Rejected/);assert.match(changes,/before\n/);assert.match(changes,/after\nsecond\n/);
  const preview=renderToStaticMarkup(createElement(CitationCode,{snapshot:conflict}));
  assert.match(preview,/HEAD[\s\S]*ours[\s\S]*ancestor[\s\S]*original[\s\S]*topic[\s\S]*theirs[\s\S]*Result[\s\S]*edited resolution/);
});
