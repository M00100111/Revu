import { useCallback, useEffect, useRef, useState } from 'react';
import { monaco, type OpenFile, type Project } from './editor';
import { api, ApiError, errorMessage } from './files';
import type { Chunk, DiffResult, ProjectStatus, ReviewAction, ReviewBulkAction, ReviewRecord, Snapshot } from '../shared/types';
import { invalidateFileReview, mapRange, reconcile, replaceExact } from '../shared/review';
import { planBulkReview } from '../shared/bulkReview';
import { externalSyncKind, rebaseExternalReview, resetForExternalSnapshot } from './externalSync';
import {onGitIndexChange} from './useGitRefresh';
import {conflictReview,updateConflictReview} from '../shared/gitConflicts';

function readBaseline(project: Project, path: string) {
  return api<Snapshot>(project.git ? 'indexBaseline' : 'baseline', { projectId: project.id, path });
}
type FileAction='save'|'discard';

export function useWorkspace(onError: (message: string) => void,onNotice:(message:string)=>void,onEdit:(id:string)=>void) {
  const [projects, setProjects] = useState<Project[]>([]);
  const projectRef = useRef(projects);
  projectRef.current = projects;
  const docs = useRef(new Map<string, OpenFile>());
  const loading = useRef(new Map<string, Promise<OpenFile>>());
  const syncing = useRef(new Map<OpenFile, Promise<void>>());
  const fileActions=useRef(new Map<OpenFile,{mode:FileAction;task:Promise<void>}>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [documents, setDocuments] = useState<OpenFile[]>([]);
  const [statuses, setStatuses] = useState<Record<string, ProjectStatus>>({});
  const [projectsLoaded,setProjectsLoaded]=useState(false);
  const [tick, setTick] = useState(0);
  const refreshTasks = useRef(new Map<string, Promise<void>>());
  const refreshAgain = useRef(new Set<string>());
  const internalEdits = useRef(new Set<string>());
  const refreshRef = useRef<(project: Project) => Promise<void>>(async () => {});
  const emit = useCallback(() => { setDocuments([...docs.current.values()]); setTick(v => v + 1); }, []);

  async function compute(file: OpenFile) {
    if (!file.project.git || file.reason || file.conflict) { file.computing = false; emit(); return; }
    const version = file.version, text = file.model.getValue(), previous = file.reviewText;
    const indexHash = file.baselineHash;
    try {
      const result = await api<DiffResult>('diff', { projectId:file.project.id, path:file.path,
        indexHash, text, previous, version });
      if (docs.current.get(file.id) !== file || file.version !== version || result.version !== version) return;
      let chunks=result.chunks;
      if(!file.baselineExists&&file.draftExists)chunks=[{
        id:'file-add',kind:'add' as const,oldStart:0,oldEnd:0,start:0,end:text.length,
        oldText:'',newText:text,line:1,fileChange:'add',
      }];
      else if(file.baselineExists&&!file.draftExists)chunks=[{
        id:'file-delete',kind:'delete' as const,oldStart:0,oldEnd:file.baseline.length,start:0,end:0,
        oldText:file.baseline,newText:'',line:1,fileChange:'delete',
      }];
      const state = reconcile(file.records, chunks, result.changes, text, file.reviewBaseChanged);
      file.records = state.records;
      file.chunks = state.chunks.map((chunk, index) => ({...chunk,id:version + ':' + index}));
      file.reviewText = text;
      file.reviewBaseChanged = false;
      file.computing = false;
      file.diffError = '';
      emit();
    } catch(error) {
      if (docs.current.get(file.id) !== file || file.version !== version) return;
      file.diffError = errorMessage(error); file.computing = false; emit();
      if (error instanceof ApiError && error.status === 409) {
        void refreshRef.current(file.project);
        return;
      }
      onError('Diff failed: '+file.diffError);
    }
  }

  function schedule(file: OpenFile) {
    // Index refreshes and review actions can supersede a diff without an edit.
    file.version++;
    clearTimeout(timers.current.get(file.id));
    file.computing = file.project.git && !file.reason && !file.conflict;
    emit();
    if (!file.computing) return;
    timers.current.set(file.id, setTimeout(() => { void compute(file); }, 180));
  }

  function discardExternalFile(file: OpenFile) {
    clearTimeout(timers.current.get(file.id));
    timers.current.delete(file.id);
    file.subscription.dispose();
    file.model.dispose();
    docs.current.delete(file.id);
  }

  async function load(project: Project, path: string): Promise<OpenFile> {
    const id = project.id + '/' + path;
    const existing = docs.current.get(id);
    if (existing) return existing;
    const pending = loading.current.get(id);
    if (pending) return pending;
    const task = (async () => {
      const [snapshot, base] = await Promise.all([
        api<Snapshot>('read', {projectId:project.id,path}),
        readBaseline(project, path),
      ]);
      if (snapshot.reason) throw new Error(snapshot.reason);
      if(!projectRef.current.some(item=>item.id===project.id))throw new Error('Folder has been closed.');
      if(!snapshot.exists)snapshot.bom=base.bom??false;
      const model = monaco.editor.createModel(snapshot.text, undefined,
        monaco.Uri.from({scheme:'file',path:'/' + id}));
      if(!snapshot.exists&&base.text.includes('\r\n')){
        model.setEOL(monaco.editor.EndOfLineSequence.CRLF);
      }
      const file: OpenFile = {
        id, project, path, name:path.split('/').pop()!, model, synced:snapshot,draftExists:snapshot.exists,
        baseline:base.text,baselineHash:base.hash,baselineExists:base.exists, reason:base.unmerged?undefined:base.reason, dirty:false, version:1, reviewText:snapshot.text,
        conflict:base.unmerged?conflictReview(model.getValue()):undefined,
        chunks:[], records:[], computing:false, syncing:false, saving:false,
        diffError:'', subscription:{dispose(){}},
      };
      file.subscription = model.onDidChangeContent(event => {
        if(file.conflict)file.conflict=updateConflictReview(file.conflict,model.getValue(),event.changes);
        if(!internalEdits.current.has(file.id)){
          onEdit(file.id);
          file.draftExists=true;
          file.records=invalidateFileReview(file.records);
        }
        file.dirty = file.draftExists !== file.synced.exists || model.getValue() !== file.synced.text;
        schedule(file);
      });
      docs.current.set(id,file);
      schedule(file);
      return file;
    })();
    loading.current.set(id,task);
    try { return await task; } finally { loading.current.delete(id); }
  }

  function sync(file: OpenFile, listedReason?: string):Promise<void> {
    const pending=syncing.current.get(file);
    if(pending)return pending;
    if(file.saving)return Promise.resolve();
    const task=syncFromDisk(file,listedReason).finally(()=>syncing.current.delete(file));
    syncing.current.set(file,task);
    return task;
  }

  async function syncFromDisk(file: OpenFile, listedReason?: string) {
    file.syncing = true; file.syncError = ''; emit();
    try {
      const [external, base] = await Promise.all([
        api<Snapshot>('read',{projectId:file.project.id,path:file.path}),
        file.project.git ? readBaseline(file.project, file.path) : undefined,
      ]);
      if (docs.current.get(file.id) !== file) return;
      const reason = base?.unmerged ? external.reason : base?.reason ?? external.reason ?? listedReason;
      const indexChanged = base !== undefined && file.baselineHash !== base.hash;
      const reasonChanged = file.reason !== reason;
      if (indexChanged || reasonChanged) {
        if(file.conflict || base?.unmerged || reasonChanged || (base && file.baselineExists !== base.exists)) file.records = [];
        file.conflict=base?.unmerged&&!reason?conflictReview(file.model.getValue()):undefined;
        file.diffError='';
        if (base) {
          file.baseline = base.text;
          file.baselineExists = base.exists;
          file.baselineHash = base.hash;
        }
        file.reviewBaseChanged = true;
        file.reason = reason;
        file.chunks = [];
        file.version++;
      }
      const kind = externalSyncKind(file.synced.hash, external);
      if (kind === 'unchanged') {
        if (indexChanged || reasonChanged || file.diffError) schedule(file);
        return;
      }
      if (kind === 'remove' && !file.baselineExists) {
        if(file.dirty)onNotice(`${file.project.name}/${file.path} was deleted externally while it had unsaved changes.`);
        discardExternalFile(file);
        return;
      }
      if (!external.exists && base) external.bom = base.bom;
      let review={text:external.text,records:[] as ReviewRecord[]};
      if(file.conflict?.records.length && file.conflict.text!==external.text) {
        const previous=file.conflict;
        const result=await api<DiffResult>('diff',{projectId:file.project.id,path:file.path,indexHash:file.baselineHash,
          text:external.text,previous:previous.text,version:file.version,conflictEdits:true});
        if(docs.current.get(file.id)!==file)return;
        if(file.conflict!==previous){void refreshRef.current(file.project);return;}
        file.conflict=updateConflictReview(previous,external.text,result.changes.map(change=>({
          rangeOffset:change.oldStart,rangeLength:change.oldEnd-change.oldStart,text:change.newText,
        })));
      }
      if(external.exists&&file.project.git&&!reason&&file.records.length){
        const result=await api<DiffResult>('diff',{projectId:file.project.id,path:file.path,
          indexHash:file.baselineHash,text:external.text,previous:external.text,version:file.version});
        if (docs.current.get(file.id) !== file) return;
        review=rebaseExternalReview(file.records,result.chunks,external.text);
      }
      if(file.dirty&&file.model.getValue()!==review.text){
        onNotice(`${file.project.name}/${file.path}: external changes replaced unsaved edits.`);
      }
      resetForExternalSnapshot(file, external, review);
      internalEdits.current.add(file.id);
      try{file.model.setValue(review.text);}finally{internalEdits.current.delete(file.id);}
      file.dirty = review.text !== external.text;
      schedule(file);
    } catch(error) {
      file.syncError = errorMessage(error);
      if (error instanceof ApiError && error.status === 409) {
        file.diffError = file.syncError;
        void refreshRef.current(file.project);
        return;
      }
      onError('Sync failed: ' + file.syncError);
    } finally { file.syncing = false; emit(); }
  }

  function applyFileChange(file:OpenFile,mode:FileAction):Promise<void> {
    const active=fileActions.current.get(file);
    if(active)return active.mode===mode?active.task:Promise.reject(new Error('Another file operation is in progress.'));
    if(docs.current.get(file.id)!==file || !file.dirty)return Promise.resolve();
    const task=changeDraft(file,mode).finally(()=>fileActions.current.delete(file));
    fileActions.current.set(file,{mode,task});
    return task;
  }

  async function changeDraft(file: OpenFile, mode:FileAction) {
    await sync(file);
    if (docs.current.get(file.id)!==file) return;
    if (file.syncError || file.reason) throw new Error(file.syncError || file.reason);
    if (!file.dirty) return;
    if (mode==='discard') {
      // Restore the working copy, including the existence of a file with a pending creation or deletion.
      file.draftExists=file.synced.exists;
      file.records=invalidateFileReview(file.records);
      if(file.conflict)file.conflict=conflictReview(file.synced.text);
      internalEdits.current.add(file.id);
      try{
        if(file.model.getValue()!==file.synced.text)file.model.setValue(file.synced.text);
      }finally{internalEdits.current.delete(file.id);}
      file.dirty=false;
      schedule(file);
      return;
    }
    file.saving = true; emit();
    const text = file.model.getValue();
    try {
      const saved = await api<Snapshot>('save', {projectId:file.project.id,path:file.path,
        text,expected:file.synced.hash,bom:file.synced.bom,exists:file.draftExists});
      file.synced = saved;file.draftExists=saved.exists;
      file.dirty = file.model.getValue() !== saved.text;
    } catch(error) {
      if (error instanceof ApiError && error.status === 409) {
        file.saving = false;
        await sync(file);
        throw new Error('Save canceled because the disk file changed.');
      }
      throw error;
    } finally {
      file.saving = false; emit();
      void refreshRef.current(file.project);
    }
  }

  async function save(file:OpenFile) {
    if(file.saving)return;
    try{await applyFileChange(file,'save');}
    catch(error){onError('Save failed: '+errorMessage(error));}
  }

  async function applyFileChanges(mode:FileAction, files:OpenFile[]) {
    const failures:string[]=[];
    for(const file of files){
      try{await applyFileChange(file,mode);}
      catch(error){failures.push(`${file.project.name}/${file.path}: ${errorMessage(error)}`);}
    }
    if(failures.length)throw new Error(failures.join('\n'));
  }

  function act(file: OpenFile, id: string, action: ReviewAction, version: number) {
    if (file.version !== version || file.computing || file.syncing || file.saving ||
        file.syncError || file.diffError || file.reason) return;
    try {
      if (action === 'undo') {
        const record = file.records.find(item => item.id === id);
        if (!record) throw new Error('This review record is no longer available.');
        if (record.decision === 'accepted') {
          file.records = file.records.filter(item => item !== record);
          schedule(file);
        } else {
          if(record.fileChange)file.draftExists=record.fileChange==='add';
          editReview(file, record, record.oldText, record.newText, undefined);
        }
      } else {
        const chunk = file.chunks.find(item => item.id === id);
        if (!chunk) throw new Error('The diff changed. Select the chunk again.');
        const record: ReviewRecord = {...chunk,id:crypto.randomUUID(),decision:action === 'accept' ? 'accepted' : 'rejected'};
        if (action === 'accept') {
          file.records.push(record);
          file.chunks = file.chunks.filter(item => item !== chunk);
          emit();
        } else {
          if(chunk.fileChange)file.draftExists=chunk.fileChange==='delete';
          editReview(file, chunk, chunk.newText, chunk.oldText, record);
        }
      }
    } catch(error) { onError(errorMessage(error)); }
  }

  function applyBulk(files:OpenFile[],action:ReviewBulkAction,confirmAction:boolean) {
    files=files.filter(file=>action==='undo'?file.records.length:file.chunks.length);
    const count=files.reduce((sum,file)=>sum+(action==='undo'?file.records.length:file.chunks.length),0);
    if(!count)return;
    const label=action[0].toUpperCase()+action.slice(1);
    const state=action==='undo'?'reviewed':'pending';
    if(confirmAction&&!window.confirm(`${label} ${count} ${state} change${count===1?'':'s'} across ${files.length} file${files.length===1?'':'s'}?`))return;
    try{
      const plans=files.map(file=>{
        if(file.computing||file.syncing||file.saving||file.syncError||file.diffError||file.reason)
          throw new Error(`${file.path} is not ready for review actions.`);
        return {file,plan:planBulkReview({text:file.model.getValue(),chunks:file.chunks,records:file.records},
          action,()=>crypto.randomUUID())};
      });
      for(const {file,plan} of plans){
        const textChanged=plan.text!==file.model.getValue();
        if(action==='reject'){
          const change=file.chunks.find(chunk=>chunk.fileChange)?.fileChange;
          if(change)file.draftExists=change==='delete';
        }
        if(action==='undo'){
          const change=file.records.find(record=>record.fileChange&&record.decision==='rejected')?.fileChange;
          if(change)file.draftExists=change==='add';
        }
        file.records=plan.records;file.chunks=plan.chunks;
        if(plan.edits.length){
          file.reviewText=plan.text;
          const edits=plan.edits.map(edit=>({range:new monaco.Range(
            file.model.getPositionAt(edit.start).lineNumber,file.model.getPositionAt(edit.start).column,
            file.model.getPositionAt(edit.end).lineNumber,file.model.getPositionAt(edit.end).column),text:edit.text}));
          internalEdits.current.add(file.id);
          try{
            file.model.pushStackElement();file.model.pushEditOperations([],edits,()=>null);file.model.pushStackElement();
          }finally{internalEdits.current.delete(file.id);}
          file.reviewText=file.model.getValue();
          const fileRecord=file.records.find(record=>record.fileChange&&record.decision==='rejected');
          if(fileRecord){fileRecord.oldText=file.reviewText;fileRecord.start=0;fileRecord.end=file.reviewText.length;}
        }
        file.dirty=file.draftExists!==file.synced.exists||file.model.getValue()!==file.synced.text;
        if(!textChanged&&action==='undo')schedule(file);
      }
      emit();
    }catch(error){onError(errorMessage(error));}
  }

  function bulk(projectIds:string[],action:ReviewBulkAction) {
    const ids=new Set(projectIds);
    applyBulk([...docs.current.values()].filter(file=>ids.has(file.project.id)),action,true);
  }

  function bulkFile(file:OpenFile,action:ReviewBulkAction) {
    applyBulk([file],action,false);
  }

  function editReview(file: OpenFile, item: Chunk, expected: string, replacement: string, added?: ReviewRecord) {
    const current = file.model.getValue();
    const text = replaceExact(current,item.start,item.end,expected,replacement);
    const delta: Chunk = {...item, oldStart:item.start,oldEnd:item.end,start:item.start,end:item.start+replacement.length};
    file.records = file.records.filter(record => record.id !== item.id).flatMap(record => {
      const mapped = mapRange(record.start,record.end,[delta]);
      return mapped ? [{...record,...mapped}] : [];
    });
    if(added) file.records.push({...added,end:item.start+replacement.length});
    // Account for this known edit now; the next diff maps only later user edits.
    file.reviewText = text;
    const start = file.model.getPositionAt(item.start), end = file.model.getPositionAt(item.end);
    internalEdits.current.add(file.id);
    try{
      file.model.pushStackElement();
      file.model.pushEditOperations([], [{range:new monaco.Range(start.lineNumber,start.column,end.lineNumber,end.column),text:replacement}], () => null);
      file.model.pushStackElement();
    }finally{internalEdits.current.delete(file.id);}
    file.reviewText=file.model.getValue();
    if(added?.fileChange&&added.decision==='rejected'){
      const record=file.records.find(record=>record.id===added.id);
      if(record){record.oldText=file.reviewText;record.start=0;record.end=file.reviewText.length;}
    }
    file.dirty=file.draftExists!==file.synced.exists||file.model.getValue()!==file.synced.text;
    schedule(file);
  }

  async function refresh(project: Project): Promise<void> {
    const running = refreshTasks.current.get(project.id);
    if(running) { refreshAgain.current.add(project.id); return running; }
    const task = (async () => {
      do {
        refreshAgain.current.delete(project.id);
        window.dispatchEvent(new CustomEvent('revu-project-changed',{detail:project.id}));
        let status = await api<ProjectStatus>('status',{projectId:project.id});
        if(status.changedHead){
          const updated=await api<Project>('refreshBase',{projectId:project.id});
          Object.assign(project,updated);
          setProjects([...projectRef.current]);
          status=await api<ProjectStatus>('status',{projectId:project.id});
        }
        setStatuses(current => ({...current,[project.id]:status}));
        for(const file of docs.current.values()) {
          if(file.project.id !== project.id || file.saving) continue;
          const listed = status.files.find(item => item.path === file.path);
          await sync(file, listed?.reason);
        }
        for(const item of status.files) {
          if(item.reason) continue;
          await load(project,item.path);
        }
        emit();
      } while(refreshAgain.current.has(project.id));
    })().catch(error => onError('Refresh failed: ' + errorMessage(error)));
    refreshTasks.current.set(project.id,task);
    try { await task; } finally { refreshTasks.current.delete(project.id); }
  }
  refreshRef.current = refresh;

  async function addProject(root?:string) {
    const project = root?await api<Project>('openRecent',{root}):await api<Project|null>('pick');
    return project?adoptProject(project):null;
  }

  function adoptProject(project:Project){
    const existing=projectRef.current.find(item=>item.id===project.id);if(existing)return existing;
    projectRef.current=[...projectRef.current,project];setProjects(projectRef.current);void refresh(project);return project;
  }

  function forgetProject(project:Project) {
    for(const [id,file] of docs.current){
      if(file.project.id!==project.id)continue;
      clearTimeout(timers.current.get(id));timers.current.delete(id);
      file.subscription.dispose();file.model.dispose();docs.current.delete(id);
    }
    projectRef.current=projectRef.current.filter(item=>item.id!==project.id);
    setProjects(projectRef.current);
    setStatuses(current=>{const next={...current};delete next[project.id];return next;});
    emit();
  }


  useEffect(() => {
    let live=true;
    void api<Project[]>('projects').then(items=>{
      if(!live) return;
      projectRef.current=items;setProjects(items);
      items.forEach(project=>void refreshRef.current(project));
    }).catch(error=>onError(errorMessage(error))).finally(()=>{if(live)setProjectsLoaded(true);});
    const refreshAll = () => projectRef.current.forEach(project=>void refreshRef.current(project));
    const refreshProject=(projectId:string,updated?:Project)=>{
      const project=projectRef.current.find(p=>p.id===projectId);
      if(project) {
        if(updated){Object.assign(project,updated);setProjects([...projectRef.current]);}
        void refreshRef.current(project);
      }
    };
    const unsubscribe=window.revu.onProjectChanged(refreshProject);
    const unwatchIndex=onGitIndexChange(refreshProject);
    window.addEventListener('focus',refreshAll);
    return ()=>{live=false;unsubscribe();unwatchIndex();window.removeEventListener('focus',refreshAll);};
  },[onError]);

  return { projects, projectsLoaded, documents, statuses, tick, load, addProject, adoptProject, forgetProject, save, applyFileChanges, act, bulk, bulkFile, refresh };
}
