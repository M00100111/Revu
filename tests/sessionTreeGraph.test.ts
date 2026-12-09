import assert from 'node:assert/strict';
import {test} from 'node:test';
import {layoutSessionTree,type VisibleSessionNode} from '../src/sessionTreeGraph';

function item(id:string,...children:VisibleSessionNode[]):VisibleSessionNode{
  for(const child of children)child.node.entry.parentId=id;
  return {node:{entry:{id,parentId:null,type:'message',timestamp:''},children:children.map(c=>c.node)},children};
}

// At every horizontal seam, trace each line back to the visible parent that started it.
// A shared side line stays active until the active child's connection splits off.
function check(tree:VisibleSessionNode[],{active=[],folded=[]}:{active?:string[];folded?:string[]}={}){
  const activeIds=new Set(active),foldedIds=new Set(folded);
  const {rows,laneCount}=layoutSessionTree(tree,foldedIds,activeIds);
  const visible=new Map<string,string|null>();
  const stack=tree.slice().reverse().map(node=>({node,parent:null as string|null}));
  while(stack.length){
    const {node,parent}=stack.pop()!,id=node.node.entry.id;
    visible.set(id,parent);
    if(!foldedIds.has(id))for(const child of node.children.slice().reverse())stack.push({node:child,parent:id});
  }
  assert.deepEqual(rows.map(r=>r.node.entry.id),[...visible.keys()],'visible DFS order');
  let incoming=new Map<number,{origin:string;active:boolean}>();
  for(const row of rows){
    const id=row.node.entry.id,parent=visible.get(id);
    assert.equal(row.active,activeIds.has(id),id+' dot color');
    const top=new Map<number,boolean>(),bottom=new Map<number,{origin:string;active:boolean}>();
    let parents=0;
    for(const lane of [row.lane,...row.edges.flatMap(e=>[e.from,e.to])]){
      assert.ok(Number.isInteger(lane)&&lane>=0&&lane<laneCount,id+' lane in bounds');
    }
    for(const e of row.edges){
      if(e.part!=='out')top.set(e.from,!!top.get(e.from)||e.active);
      if(e.part==='in'){
        parents++;
        assert.equal(e.to,row.lane,id+' incoming line meets dot');
        assert.equal(incoming.get(e.from)?.origin,parent,id+' connects to actual visible parent');
        assert.equal(e.active,row.active,id+' incoming line has the child path color');
      }else{
        if(e.part==='out')assert.equal(e.from,row.lane,id+' outgoing line starts at dot');
        else if(e.from===e.to)assert.notEqual(e.from,row.lane,id+' unrelated line avoids dot');
        const origin=e.part==='out'?id:incoming.get(e.from)?.origin;
        assert.ok(origin,id+' through line has an origin');
        assert.ok(!bottom.has(e.to),id+' distinct outgoing lanes');
        bottom.set(e.to,{origin,active:e.active});
      }
    }
    assert.equal(parents,parent===null?0:1,id+' has one incoming edge per visible parent');
    if(parent===null)assert.equal(incoming.size,0,'no edge crosses a forest root');
    assert.deepEqual(top,new Map([...incoming].map(([lane,e])=>[lane,e.active])),id+' boundary matches previous row in lane and color');
    assert.ok([...bottom.values()].filter(e=>e.active).length<=1,id+' only one active path crosses the boundary');
    incoming=bottom;
  }
  assert.equal(incoming.size,0,'all lines end with the visible forest');
  return {rows,laneCount};
}

test('empty forests, isolated roots and unary chains do not open side lanes',()=>{
  assert.deepEqual(check([]),{rows:[],laneCount:0});
  const {rows,laneCount}=check([item('solo'),item('start',item('mid',item('end'))),item('last')],{active:['start','mid']});
  assert.equal(laneCount,1);
  assert.deepEqual(rows.map(r=>r.lane),[0,0,0,0,0]);
  assert.deepEqual(rows[0].edges,[]);assert.deepEqual(rows[4].edges,[]);
  assert.ok(rows[2].edges.filter(e=>e.part==='out').every(e=>!e.active),'color stops at the current history entry');
});

test('many siblings share one side line, including when an interior sibling is active',()=>{
  const leaves=Array.from({length:70},(_,i)=>item('child'+i));
  const {rows,laneCount}=check([item('root',...leaves)],{active:['root','child35']});
  assert.equal(laneCount,2);
  assert.equal(rows[0].lane,rows[1].lane,'first child inherits parent column');
  assert.equal(rows[0].edges.filter(e=>e.part==='out').length,2,'one continuation and one shared line');
  assert.ok(rows[1].edges.some(e=>e.part==='through'&&e.active),'active line crosses an inactive earlier sibling');
  assert.ok(rows[36].edges.some(e=>e.part==='in'&&e.active),'active sibling receives the shared line');
  assert.ok(rows[36].edges.some(e=>e.part==='through'&&!e.active),'line to remaining siblings turns gray');
  assert.ok(rows.slice(37).every(row=>row.edges.every(e=>!e.active)));
  assert.deepEqual(rows.at(-1)!.edges.map(e=>e.part),['in'],'last sibling closes the line');
});

test('nested forks retain their own parent through both sibling groups',()=>{
  const graph=item('a',item('b',item('c',item('d'),item('e')),item('f')),item('g',item('h'),item('i')),item('j'));
  const {rows,laneCount}=check([graph],{active:['a','b','c','d']});
  const byId=new Map(rows.map(r=>[r.node.entry.id,r]));
  assert.equal(laneCount,4);
  for(const [parent,first] of [['a','b'],['b','c'],['c','d'],['g','h']]){
    assert.equal(byId.get(parent)!.lane,byId.get(first)!.lane,'first child keeps '+parent+' column');
  }
  assert.equal(byId.get('d')!.edges.filter(e=>e.part==='through'&&!e.active).length,3,'all enclosing side lines stay gray through the active leaf');
  const shared=check([graph],{active:['a','b']});
  assert.ok(shared.rows.find(r=>r.node.entry.id==='b')!.edges.filter(e=>e.part==='out').every(e=>!e.active));
});

test('folding hides only that subtree and never leaves phantom outgoing edges',()=>{
  const tree=item('r',item('first',item('inner',item('one'),item('two')),item('side')),item('last'));
  const {rows,laneCount}=check([tree],{active:['r','first','inner','two'],folded:['first']});
  assert.deepEqual(rows.map(r=>r.node.entry.id),['r','first','last']);
  assert.equal(laneCount,2);
  assert.equal(rows[1].foldable,true);
  assert.ok(rows[1].edges.every(e=>e.part!=='out'));
  const foldedRoot=check([tree],{folded:['r']});
  assert.equal(foldedRoot.laneCount,1);
  assert.deepEqual(foldedRoot.rows[0].edges,[]);
  assert.equal(foldedRoot.rows[0].foldable,true);
});

test('promoted descendants connect to their visible parent, not a filtered raw entry',()=>{
  const original=item('root',item('hidden',item('visibleA'),item('visibleB')),item('third'));
  const tree={node:original.node,children:[...original.children[0].children,original.children[1]]};
  const {rows,laneCount}=check([tree,item('other root')],{active:['root','hidden','visibleB']});
  assert.equal(laneCount,2);
  assert.deepEqual(rows.map(r=>r.node.entry.id),['root','visibleA','visibleB','third','other root']);
});
