import type {DraftSelection} from '../shared/citations';

export interface ChatDraft {text:string;items:DraftSelection[];caret?:number;freshCitationTail?:boolean}
export type BranchSlot=number|`node:${string}`;
export const branchSlot=(number:number|null,leafId:string|null):BranchSlot=>number??`node:${leafId??''}`;

/** The composer owns the active draft. Only drafts left behind by navigation live here. */
export class SessionBranchDrafts {
  private drafts=new Map<BranchSlot,ChatDraft>();
  slot?:BranchSlot;
  count=0;
  revision=0;
  // Pi edits a selected user message at its parent. Remember which tip the user chose.
  choice?:{number:number;tipId:string;leafId:string|null};

  current(branches:readonly {number:number;tipId:string}[],leafId:string|null,inferred:number|null){
    const chosen=this.choice;
    return chosen&&chosen.leafId===leafId&&branches[chosen.number-1]?.tipId===chosen.tipId?chosen.number:inferred;
  }

  move(to:BranchSlot,draft:ChatDraft,fallback:ChatDraft,preferFallback=false){
    if(this.slot!==undefined)this.drafts.set(this.slot,draft);
    const saved=this.drafts.get(to);
    this.slot=to;
    this.drafts.delete(to);
    return !preferFallback&&saved&&(saved.text.length||saved.items.length)?saved:fallback;
  }
}
