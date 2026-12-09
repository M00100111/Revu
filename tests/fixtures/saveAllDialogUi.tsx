import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import SaveAllDialog from '../../src/SaveAllDialog';
import type {OpenFile} from '../../src/editor';

const root=createRoot(document.body.appendChild(document.createElement('main')));
const files=['Alpha','Beta','Alpha'].map((name,index)=>({
  id:String(index),path:['src/a.ts','b.ts','src/c.ts'][index],project:{id:name,name,root:'/projects/'+name}
} as OpenFile));
let resolveAction:()=>void=()=>{},rejectAction:(error:Error)=>void=()=>{};
const calls:{mode:string;ids:string[]}[]=[];
function render(ids=files.map(file=>file.id)){
  flushSync(()=>root.render(<SaveAllDialog files={files.filter(file=>ids.includes(file.id))}
    onClose={()=>root.render(null)} onApply={(mode,selected)=>{
      calls.push({mode,ids:selected.map(file=>file.id)});
      return new Promise((resolve,reject)=>{resolveAction=resolve;rejectAction=reject;});
    }}/>));
}
Object.assign(window,{saveAllTest:{render,calls,succeed:()=>resolveAction(),fail:()=>rejectAction(new Error('File changed on disk.'))}});
render();
