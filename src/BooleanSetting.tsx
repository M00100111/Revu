export default function BooleanSetting({label,description,value,onChange,disabled=false,tooltip,labels=['Off','On']}:{
  label:string;description:string;value:boolean;onChange:(value:boolean)=>void;disabled?:boolean;tooltip?:string;labels?:readonly [string,string];
}){
  return <div className={'setting-row'+(disabled?' disabled':'')} title={tooltip}>
    <span><strong>{label}</strong><small>{description}</small></span>
    <div className="setting-options" role="group" aria-label={label}>
      {[false,true].map(option=><button key={String(option)} type="button" disabled={disabled}
        data-option={option?'on':'off'} aria-pressed={value===option} className={value===option?'active':''} onClick={()=>onChange(option)}>
        {labels[option?1:0]}
      </button>)}
    </div>
  </div>;
}
