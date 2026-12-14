import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import NotificationCenter,{type AppNotification} from '../../src/NotificationCenter';

const notifications:AppNotification[]=[
  {id:'first',message:'  First line\r\n第二行\n\n  Details  ',level:'warning',read:false,
    toast:true,count:3,createdAt:42,action:{type:'open-agent-session',projectId:'project',sessionId:'session'}},
  {id:'second',message:'Other message',level:'error',read:true,toast:true,count:1,createdAt:43},
];
const copies:string[]=[],actions:string[]=[];
const fixture={copies,actions,copySucceeds:true,render};
Object.assign(window,{notificationTest:fixture,revu:{copyText:async(text:string)=>{copies.push(text);return fixture.copySucceeds;}}});
const root=createRoot(document.body.appendChild(document.createElement('main')));
function render(items:AppNotification[]=notifications){
  flushSync(()=>root.render(<NotificationCenter notifications={items} open onClose={()=>actions.push('close')}
    onDismissToast={id=>actions.push('dismiss '+id)} onActivate={(id,target)=>actions.push((target??'activate')+' '+id)} onDelete={id=>actions.push('delete '+id)}
    onReadAll={()=>actions.push('read all')} onClear={()=>actions.push('clear')}/>));
}
render();
