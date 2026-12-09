const assert=require('node:assert/strict');
const {mkdirSync,writeFileSync}=require('node:fs');
const {join}=require('node:path');

module.exports=async function checkSessionTreeGraph({win,run,until,count}){
  win.setContentSize(1020,694);
  await until(()=>run('window.innerWidth===1020&&window.innerHeight===694'),'preview viewport after resizing');
  await run("document.documentElement.dataset.theme='light';branchTest.showNestedTree()");
  await until(async()=>await count('svg.session-tree-graph circle.session-tree-path')===16,'nested tree graph with all nodes');
  await run("document.querySelector('.session-tree-label-time input').click()");
  assert.equal(await count('.session-tree-row time'),1,'the labeled row also displays its timestamp');
  const graph=()=>run(`[...document.querySelectorAll('.session-tree-row')].map(row=>{
    const svg=row.querySelector('svg.session-tree-graph'),dot=svg.querySelector('circle.session-tree-path');
    const text=row.querySelector('.session-tree-text'),box=svg.getBoundingClientRect();
    const edges=[...svg.querySelectorAll('path.session-tree-edge')].map(edge=>{
      const m=edge.getScreenCTM(),length=edge.getTotalLength();
      const points=[0,.25,.5,.75,1].map(t=>{const p=edge.getPointAtLength(t*length).matrixTransform(m);return [p.x,p.y];});
      return {active:edge.classList.contains('active'),d:edge.getAttribute('d'),stroke:getComputedStyle(edge).stroke,points};
    });
    return {title:text.title,left:text.getBoundingClientRect().left,content:row.querySelector('.session-tree-entry-content').getBoundingClientRect().left,
      label:!!row.querySelector('.session-tree-label'),width:box.width,top:box.top,bottom:box.bottom,edges,active:dot.classList.contains('active'),
      fill:getComputedStyle(dot).fill,selected:row.classList.contains('selected')};
  })`);
  const aligned=values=>Math.max(...values)-Math.min(...values)<.5;
  const rows=await graph(),edges=rows.flatMap(row=>row.edges);
  assert.ok(rows.some(row=>row.label)&&aligned(rows.map(row=>row.content))&&aligned(rows.map(row=>row.left)),
    'all entries share one text column, including labeled and timestamped entries');
  assert.ok(rows.every(row=>row.width>0)&&aligned(rows.map(row=>row.width)),'all graph rows reserve the same width');
  assert.equal(rows.filter(row=>row.active).length,10,'ten nodes belong to the current root-to-leaf path');
  assert.ok(edges.some(edge=>aligned(edge.points.map(p=>p[0]))&&Math.abs(edge.points[0][1]-edge.points[4][1])>3),'straight parent/child segments are drawn');
  assert.ok(edges.some(edge=>/[cqsa]/i.test(edge.d)&&!aligned(edge.points.map(p=>p[0]))),'a fork changes lanes using a curve');
  assert.ok(rows.some(row=>row.edges.some(e=>e.active)&&row.edges.some(e=>!e.active)),'one row can carry both active and inactive edges');
  const paint=values=>[...new Set(values)];
  const active=paint(edges.filter(e=>e.active).map(e=>e.stroke)),inactive=paint(edges.filter(e=>!e.active).map(e=>e.stroke));
  assert.ok(active.length===1&&inactive.length===1&&active[0]!==inactive[0]&&![...active,...inactive].includes('none'),'active and inactive edges have distinct visible strokes');
  assert.notEqual(rows.find(row=>row.active).fill,rows.find(row=>!row.active).fill,'node colors distinguish the same two paths');
  // Adjacent SVGs must meet at the same x on either side of a row boundary, including
  // inactive lanes carried through an active subtree.
  const endpoints=edge=>[edge.points[0],edge.points[4]];
  assert.ok(rows.some((row,i)=>i>0&&row.active&&rows[i-1].active&&row.edges.some(e=>!e.active&&endpoints(e).some(([x,y])=>
    Math.abs(y-row.top)<1&&rows[i-1].edges.some(prev=>!prev.active&&endpoints(prev).some(([px,py])=>Math.abs(px-x)<1&&Math.abs(py-y)<1))))),
  'an inactive edge continues across adjacent active rows');

  const outputFlag=process.argv.indexOf('--preview-dir');
  if(outputFlag>=0){
    const directory=process.argv[outputFlag+1];assert.ok(directory,'--preview-dir needs a directory');mkdirSync(directory,{recursive:true});
    for(const theme of ['light','dark']){
      await run(`document.documentElement.dataset.theme=${JSON.stringify(theme)}`);
      // Force a native frame in the hidden window before taking the exact modal crop.
      await win.webContents.capturePage();
      const clip=await run(`(()=>{const b=document.querySelector('.session-tree-dialog').getBoundingClientRect();const x=Math.floor(b.left),y=Math.floor(b.top);
        return {x,y,width:Math.ceil(b.right)-x,height:Math.ceil(b.bottom)-y};})()`);
      const image=await win.webContents.capturePage(clip);
      const file=join(directory,'session-tree-'+theme+'.png');writeFileSync(file,image.toPNG());console.log('Saved '+file);
    }
    await run("document.documentElement.dataset.theme='light'");
  }
  const inactiveTitle=rows.find(row=>!row.active).title;
  await run(`[...document.querySelectorAll('.session-tree-text')].find(el=>el.title===${JSON.stringify(inactiveTitle)}).click()`);
  const picked=await graph();
  assert.ok(picked.find(row=>row.title===inactiveTitle).selected,'single click selects an inactive row');
  const colors=items=>items.map(row=>[row.title,row.active,row.fill,row.edges.map(e=>[e.d,e.stroke,e.active])]);
  assert.deepEqual(colors(picked),colors(rows),'selection leaves every node and edge on its original path');

  const foldGuide=()=>run("document.querySelector('.session-tree-text[title=\"user: 把这条规则写进 README。\"]').closest('.session-tree-row').querySelector('.session-tree-fold').click()");
  await foldGuide();const folded=await graph();
  assert.ok(folded.some(row=>row.title.includes('写进 README'))&&!folded.some(row=>row.title.includes('先说明宽窗'))&&folded.some(row=>row.title.includes('先跑一次')),'folding keeps the parent and other siblings visible');
  await foldGuide();assert.equal((await graph()).length,16);
  const search=value=>run(`(()=>{const field=document.querySelector('input[aria-label="Search session tree"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(value)});
    field.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await search('README');const matches=await graph();
  assert.equal(matches.length,2);assert.ok(matches.every(row=>row.active&&row.title.includes('README')));
  assert.ok(matches.some(row=>row.edges.some(edge=>edge.active)),'matches retain a connection across hidden entries');
  await search('归档');const roots=await graph();
  assert.equal(roots.length,2);assert.ok(roots.every(row=>row.edges.length===0),'two separate matching roots get no invented connecting line');
  await search('');
  const view=name=>run(`[...document.querySelectorAll('.session-tree-view button')].find(el=>el.textContent===${JSON.stringify(name)}).click()`);
  await view('Active');const activeOnly=await graph();
  assert.equal(activeOnly.length,10);assert.ok(activeOnly.every(row=>row.active&&row.edges.every(edge=>edge.active)),'Active view omits inactive lanes');
  const touches=(row,y)=>row.edges.some(edge=>endpoints(edge).some(([,py])=>Math.abs(y-py)<1));
  assert.ok(activeOnly.every((row,i)=>touches(row,row.top)===(i>0)&&touches(row,row.bottom)===(i<activeOnly.length-1)),
    'the straight chain meets every shared row boundary and ends at its two terminal dots');
  await view('Tree');assert.equal((await graph()).length,16);
};
