import type {monaco} from './editor';

// Monaco renders the toolbar in a view zone, outside the DOM of its code lines.
export function trackChunkHover(editor:monaco.editor.IStandaloneCodeEditor, zoneAtLine:(line:number)=>HTMLElement|undefined){
  let hovered:HTMLElement|undefined;
  function set(node?:HTMLElement){
    if(node===hovered)return;
    hovered?.classList.remove('chunk-hovered');
    node?.classList.add('chunk-hovered');
    hovered=node;
  }
  const clear=()=>set();
  const move=editor.onMouseMove(({target})=>{
    if(!target.position||target.element?.closest('.inline-review'))clear();
    else set(zoneAtLine(target.position.lineNumber));
  });
  const leave=editor.onMouseLeave(clear);
  const scroll=editor.onDidScrollChange(event=>{if(event.scrollTopChanged)clear();});
  return {clear,dispose(){move.dispose();leave.dispose();scroll.dispose();clear();}};
}
