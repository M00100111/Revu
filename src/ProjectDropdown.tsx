import { useEffect, useRef, useState } from 'react';
import type { Project } from './editor';
import Icon, {type IconName} from './Icon';
import { usePanelWindow } from './PanelPortal';

export default function ProjectDropdown({projects,value,onChange,allowAll=true,label='Review project',icon,title,displayName,showBadge}:{
  displayName?:string;
  showBadge?:boolean;
  icon?:IconName;
  title?:string;
  projects:(Pick<Project,'id'|'name'> & {description?:string;badge?:string;icon?:IconName})[];value:string;onChange:(value:string)=>void;allowAll?:boolean;label?:string;
}){
  const [open,setOpen]=useState(false);
  const root=useRef<HTMLDivElement>(null);
  const view=usePanelWindow();
  useEffect(()=>{
    if(!open)return;
    const close=(event:PointerEvent)=>{if(!root.current?.contains(event.target as Node))setOpen(false);};
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape')setOpen(false);};
    view.addEventListener('pointerdown',close);view.addEventListener('keydown',escape);
    return()=>{view.removeEventListener('pointerdown',close);view.removeEventListener('keydown',escape);};
  },[open,view]);
  const current=projects.find(project=>project.id===value);
  const selected=displayName??current?.name??(allowAll?'All Projects':'Select project');
  const choose=(next:string)=>{onChange(next);setOpen(false);};
  return <div className="project-dropdown" ref={root}>
    <button className="project-dropdown-trigger" title={title} aria-label={label+' · '+selected} aria-haspopup="listbox" aria-expanded={open} onClick={()=>setOpen(!open)}>
      {icon&&<Icon name={icon} size={14}/>}
      <span title={selected}>{selected}</span>
      {showBadge&&current?.badge&&<small className="project-dropdown-badge">{current.badge}</small>}
      <Icon name="down" size={11}/>
    </button>
    {open&&<div className="project-dropdown-menu" role="listbox" aria-label={label}>
      {allowAll&&<button className={value==='all'?'selected':''} role="option" aria-selected={value==='all'} onClick={()=>choose('all')}>All Projects</button>}
      {projects.map(project=><button key={project.id} className={value===project.id?'selected':''}
        role="option" aria-selected={value===project.id} onClick={()=>choose(project.id)}>
        {project.icon && <Icon name={project.icon} size={14}/>}
        {project.description ? <>
          {value===project.id&&<Icon name="check" size={12}/>}
          <span title={project.name}>{project.name}</span>
          <small title={project.description}>{project.description}</small>
        </> : project.badge ? <>
          <span title={project.name}>{project.name}</span>
          <small className="project-dropdown-badge">{project.badge}</small>
        </> : project.name}
      </button>)}
    </div>}
  </div>;
}
