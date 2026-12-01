import { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import {changedRanges, inlineDiff} from '../shared/inlineDiff';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import CssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';

self.MonacoEnvironment = {
  getWorker(_, label) {
    if (label === 'json') return new JsonWorker();
    if (['css', 'scss', 'less'].includes(label)) return new CssWorker();
    if (['html', 'handlebars', 'razor'].includes(label)) return new HtmlWorker();
    if (['typescript', 'javascript'].includes(label)) return new TsWorker();
    return new EditorWorker();
  },
};
loader.config({ monaco });

export function markModifiedCharacters(model:monaco.editor.ITextModel, chunk:Pick<Chunk,'kind'|'start'|'newText'|'oldText'>,
  marks:monaco.editor.IModelDeltaDecoration[]) {
  if (chunk.kind !== 'modify') return;
  for (const range of changedRanges(inlineDiff(chunk.oldText,chunk.newText).after)) {
    const start = model.getPositionAt(chunk.start + range.start);
    const end = model.getPositionAt(chunk.start + range.end);
    marks.push({range:monaco.Range.fromPositions(start,end), options:{inlineClassName:'review-inline-added'}});
  }
}

export async function tokenizeSnapshot(text:string,language:string){
  await monaco.editor.colorize('',language,{});
  return monaco.editor.tokenize(text,language);
}
const mix=(base:string,target:number,amount:number)=>{
  const values=[1,3,5].map(index=>Number.parseInt(base.slice(index,index+2),16));
  return '#'+values.map(value=>Math.round(value*(1-amount)+target*amount).toString(16).padStart(2,'0')).join('');
};
export function defineRevuThemes(lightBackground='#FFFFFF',darkBackground='#191919'){
  monaco.editor.defineTheme('revu-light',{
    base:'vs',inherit:true,rules:[],colors:{
      'editor.background':lightBackground,
      'editorLineNumber.foreground':'#b0b0b0',
      'editorLineNumber.activeForeground':'#333333',
      'editor.lineHighlightBackground':mix(lightBackground,0,.0314),
      'editor.selectionBackground':mix(lightBackground,0,.1176),
    },
  });
  monaco.editor.defineTheme('revu-dark',{
    base:'vs-dark',inherit:true,rules:[],colors:{
      'editor.background':darkBackground,
      'editorLineNumber.foreground':'#606060',
      'editorLineNumber.activeForeground':'#dddddd',
      'editor.lineHighlightBackground':mix(darkBackground,255,.0304),
      'editor.selectionBackground':mix(darkBackground,255,.1565),
    },
  });
}
defineRevuThemes();
export { monaco };
export type { Project } from '../shared/types';
import type { Project, Snapshot, Chunk, ReviewRecord } from '../shared/types';
import type { ConflictReview } from '../shared/gitConflicts';
export interface OpenFile {
  id: string;
  project: Project;
  path: string;
  name: string;
  model: monaco.editor.ITextModel;
  subscription: monaco.IDisposable;
  synced: Snapshot;
  draftExists: boolean;
  baseline: string;
  baselineHash?: string;
  baselineExists: boolean;
  reviewBaseChanged?: boolean;
  dirty: boolean;
  version: number;
  reviewText: string;
  chunks: Chunk[];
  records: ReviewRecord[];
  conflict?: ConflictReview;
  computing: boolean;
  syncing: boolean;
  saving: boolean;
  diffError: string;
  syncError?: string;
  reason?: string;
}
