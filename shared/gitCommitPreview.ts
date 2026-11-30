import type {Chunk} from './types';

export interface GitCommitParent {
  sha:string;
  shortSha:string;
  subject:string;
}

export interface GitCommitChanges {
  sha:string;
  shortSha:string;
  parents:GitCommitParent[];
  parentNumber:number;
  files:{path:string;kind:'A'|'M'|'D'}[];
}

export interface GitCommitFilePreview extends GitFileSnapshot {
  sha:string;
  shortSha:string;
  parentSha:string|null;
  parentShortSha:string|null;
  parentNumber:number;
  parentCount:number;
}

export interface GitFileSnapshot {
  path:string;
  text:string;
  chunks:Chunk[];
  deleted:boolean;
  reason?:string;
  diffMessage?:string;
}

export function commitPreviewLabels(file:GitCommitFilePreview) {
  const filename=file.path.split('/').at(-1);
  const parent=file.parentCount>1?' · P'+file.parentNumber:'';
  return {name:filename+' · '+file.shortSha+parent,
    title:file.path+' · '+(file.parentShortSha??'Empty tree')+' → '+file.shortSha};
}
