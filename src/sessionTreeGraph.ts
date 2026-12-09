import type {PiSessionTreeNode} from '../shared/piTypes';

export interface VisibleSessionNode {node:PiSessionTreeNode;children:VisibleSessionNode[]}
interface GraphEdge {part:'in'|'out'|'through';from:number;to:number;active:boolean}
export interface SessionGraphRow {node:PiSessionTreeNode;active:boolean;foldable:boolean;lane:number;edges:GraphEdge[]}

/** The input is the visible forest, already filtered and ordered by the dialog. */
export function layoutSessionTree(tree:readonly VisibleSessionNode[],folded:ReadonlySet<string>,activePath:ReadonlySet<string>){
  interface Trunk {lane:number;active:boolean;outer?:Trunk}
  interface Frame {item:VisibleSessionNode;base:number;parent?:number;first:boolean;trunk?:Trunk}
  interface Position extends Frame {firstChild?:number;activeSide:boolean;lane:number}
  const positions:Position[]=[];
  const stack:Frame[]=tree.map(item=>({item,base:0,first:true})).reverse();
  let laneCount=0;
  while(stack.length){
    const frame=stack.pop()!,index=positions.length;
    const position:Position={...frame,lane:frame.base,activeSide:false};
    positions.push(position);
    laneCount=Math.max(laneCount,frame.base+1);
    if(frame.first&&frame.parent!==undefined)positions[frame.parent].firstChild=index;
    if(folded.has(frame.item.node.entry.id))continue;
    const children=frame.item.children;
    // Pending siblings of the same parent share one trunk. The final child
    // can reuse that space because no later sibling needs a line past it.
    for(let i=children.length-1;i>=0;i--){
      const child=children[i],hasLater=i<children.length-1;
      const trunk=hasLater?{lane:frame.base,active:position.activeSide,outer:frame.trunk}:frame.trunk;
      stack.push({item:child,base:frame.base+(hasLater?1:0),parent:index,first:i===0,trunk});
      if(i>0&&activePath.has(child.node.entry.id))position.activeSide=true;
    }
  }
  // Keep each first-child chain vertical. Nested forks occupy the space
  // between that chain and the still-open trunks of its ancestors.
  for(let i=positions.length-1;i>=0;i--){
    const p=positions[i];
    if(p.firstChild!==undefined)p.lane=positions[p.firstChild].lane;
  }
  const column=(lane:number)=>laneCount-1-lane;
  const rows:SessionGraphRow[]=positions.map(p=>{
    const {node,children}=p.item,lane=column(p.lane),active=activePath.has(node.entry.id);
    const edges:GraphEdge[]=[];
    for(let t=p.trunk;t;t=t.outer){
      const x=column(t.lane);edges.push({part:'through',from:x,to:x,active:t.active});
    }
    const parent=p.parent===undefined?undefined:positions[p.parent];
    if(parent)edges.push({part:'in',from:column(p.first?parent.lane:parent.base),to:lane,active});
    if(p.firstChild!==undefined){
      edges.push({part:'out',from:lane,to:lane,active:activePath.has(children[0].node.entry.id)});
      if(children.length>1)edges.push({part:'out',from:lane,to:column(p.base),active:p.activeSide});
    }
    return {node,active,lane,edges,foldable:children.length>0&&(!parent||parent.item.children.length>1)};
  });
  return {rows,laneCount};
}
