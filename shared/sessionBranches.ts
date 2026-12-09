import type {PiSessionEntry} from './piTypes';

interface SessionBranch {number:number;tipId:string}

/** Number the tips of a complete session in append order, independent of tree display order. */
export function sessionBranches(entries:readonly PiSessionEntry[],leafId:string|null):{branches:SessionBranch[];current:number|null}{
  const branches:SessionBranch[]=[];
  const nodes=new Map<string,{branch:SessionBranch;withinSelection:boolean}>();
  for(const {id,parentId} of entries){
    if(nodes.has(id))continue;
    const parent=parentId===null?undefined:nodes.get(parentId);
    let branch:SessionBranch;
    if(parent&&parent.branch.tipId===parentId){
      // The first child extends the existing branch. Later siblings start new ones.
      branch=parent.branch;
      branch.tipId=id;
    }else{
      branch={number:branches.length+1,tipId:id};
      branches.push(branch);
    }
    nodes.set(id,{branch,withinSelection:id===leafId||parent?.withinSelection===true});
  }
  let current:number|null=null;
  for(const branch of branches){
    if(!nodes.get(branch.tipId)?.withinSelection)continue;
    if(current!==null)return {branches,current:null};
    current=branch.number;
  }
  return {branches,current};
}
