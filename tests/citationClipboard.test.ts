import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readCitationTransfer, writeCitationTransfer, type CitationClipboard} from '../shared/citationClipboard';
import type {DraftSelection} from '../shared/citations';

test('clipboard restores matching snapshots and falls back to text if a flavor or occurrence is inconsistent', () => {
  const values = new Map<string,string>();
  const data = {getData:(type:string) => values.get(type) ?? '',
    setData:(type:string,value:string) => {values.set(type,value);}} as DataTransfer;
  const token = '@"file.ts"#L2';
  const selection: DraftSelection = {path:'file.ts',language:'typescript',startLine:2,endLine:2,
    startColumn:1,endColumn:2,offset:0,text:'a'};
  const source: CitationClipboard = {version:1,sourceRoot:'D:/repo',text:token+'\n'+token,
    items:[selection,{...selection,offset:token.length+1,text:'b'}]};
  writeCitationTransfer(data,source);
  data.setData('text/plain',source.text.replace('\n','\r\n'));
  assert.deepEqual(readCitationTransfer(data),source);
  for (const items of [[selection,selection], [...source.items].reverse(), [{...selection,path:'wrong.ts'}]]) {
    writeCitationTransfer(data,{...source,items});
    assert.equal(readCitationTransfer(data),null);
  }
  writeCitationTransfer(data,source);
  data.setData('text/plain','a plain paste');
  assert.equal(readCitationTransfer(data),null);
  values.clear();
  data.setData('text/plain',token);
  assert.equal(readCitationTransfer(data),null);
});
