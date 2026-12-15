import type {DraftSelection} from '../shared/citations';
import type {PiSessionEntry} from '../shared/piTypes';

export interface ChatDraft {text:string;items:DraftSelection[];caret?:number;freshCitationTail?:boolean}
export type BranchSlot=number|`node:${string}`|`edit:${string}`;
export const branchSlot=(number:number|null,leafId:string|null):BranchSlot=>number??`node:${leafId??''}`;

/** The composer owns the active draft. Only drafts left behind by navigation live here. */
export class SessionBranchDrafts {
  private drafts=new Map<BranchSlot,ChatDraft>();
  slot?:BranchSlot;
  count=0;
  revision=0;
  // Pi edits a selected user message at its parent. Remember which tip the user chose.
  choice?:{number:number;tipId:string;leafId:string|null};
  checkout?:{leafId:string|null;returnBranch:number|null};

  checkoutAt(entries:readonly PiSessionEntry[],leafId:string|null){
    const checkout=this.checkout;
    if(!checkout)return;
    // Settings, labels and cache usage may advance the leaf while the user edits.
    // Walk backwards in append order to distinguish those from a new conversation.
    for(let i=entries.length-1;i>=0&&leafId!==checkout.leafId;i--){
      const entry=entries[i];
      if(entry.id!==leafId)continue;
      if(entry.type==='message'||entry.type==='custom_message')return;
      leafId=entry.parentId;
    }
    return leafId===checkout.leafId?checkout:undefined;
  }

  submitted(){
    if(!this.checkout)return;
    this.checkout=undefined;
    this.slot=undefined;
  }

  current(branches:readonly {number:number;tipId:string}[],leafId:string|null,inferred:number|null){
    const chosen=this.choice;
    return chosen&&chosen.leafId===leafId&&branches[chosen.number-1]?.tipId===chosen.tipId?chosen.number:inferred;
  }

  navigate(entryId:string,leafId:string|null,number:number|undefined,atParent:boolean,draft:ChatDraft,fallback:ChatDraft){
    this.choice=number!==undefined&&atParent?{number,tipId:entryId,leafId}:undefined;
    if(number===undefined){
      const returnBranch=this.checkout?.returnBranch??(typeof this.slot==='number'?this.slot:null);
      this.checkout={leafId,returnBranch};
      // Sibling messages share the same Pi leaf when edited. Key each draft by its message.
      return this.move(`edit:${entryId}`,draft,fallback);
    }
    this.checkout=undefined;
    return this.move(number,draft,fallback);
  }

  move(to:BranchSlot,draft:ChatDraft,fallback:ChatDraft){
    if(this.slot!==undefined)this.drafts.set(this.slot,draft);
    const saved=this.drafts.get(to);
    this.slot=to;
    this.drafts.delete(to);
    return saved??fallback;
  }
}
