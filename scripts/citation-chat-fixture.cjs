const {buildSync}=require('esbuild');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {pathToFileURL}=require('node:url');

module.exports=function createChatFixture(window){
  const web=window.webContents;
  const chatBundle=buildSync({entryPoints:['tests/fixtures/citationChatUi.tsx'],bundle:true,write:false,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"','import.meta.url':JSON.stringify(pathToFileURL(resolve('src/Icon.tsx')).href)}});
  return async(resetToolbar=false, messages=[], configureAgent)=>{
    await window.loadURL(pathToFileURL(resolve('tests/fixtures/citationUi.html')).href);await web.insertCSS(readFileSync('src/styles.css','utf8'));
    await web.executeJavaScript("localStorage.removeItem('revu-recent-chat-projects')");
    await web.insertCSS('main .agent-chat { height: calc(100vh - 32px); }');
    if(resetToolbar)await web.executeJavaScript("for(const id of ['commands','mention','choose-file','direct-bash'])localStorage.removeItem('revu-show-chat-'+id);");
    await web.executeJavaScript(`window.calls=[];window.fixtureMessages=${JSON.stringify(messages)};window.revu={
    invoke:async({action,projectId,prefix,searchProject})=>{
      if(action!=='chatDirectory')return {ok:true,value:[]};
      const root='D:/work/'+projectId,other=projectId==='Test1'?'Test2':'Test1';
      const directory=prefix==='../../'?'D:/':prefix==='../'?'D:/work':prefix==='../'+other+'/'?'D:/work/'+other:prefix==='some dir/'?root+'/some dir':root;
      const breadcrumbs=directory==='D:/'||directory==='D:/work'?[{name:'D:/',query:'../../'}]:[];
      if(directory!=='D:/')breadcrumbs.push({name:'work',query:'../'});
      const entries=directory==='D:/'?['work/']:directory==='D:/work'?['Test1/','Test2/']:directory.endsWith('/some dir')?['a.ts','z.ts']:['some dir/','z-dir/','a.ts',...Array.from({length:12},(_,i)=>'file'+i+'.ts'),'z.ts'];
      if(directory!=='D:/work'&&directory!=='D:/')breadcrumbs.push(directory==='D:/work/'+other?{name:other,query:prefix}:{name:projectId,query:''});
      if(directory.endsWith('/some dir'))breadcrumbs.push({name:'some dir',query:prefix});
      if(searchProject)entries.push('some dir/a.ts');
      return {ok:true,value:{directory,breadcrumbs,entries:entries.map(path=>({path,kind:path.endsWith('/')?'directory':'file'}))}};
    },
    chooseChatFiles:async(...args)=>{calls.push(['choose',...args]);return window.picked??[];},
    agent:new Proxy({onEvent:()=>()=>{}},{get:(target,method)=>target[method]??(async(projectId,sessionId,...args)=>{
      calls.push([method,projectId,sessionId,...args]);const value=method==='latestSession'?{id:'first',ready:true}:method==='readSessionHistory'?null:['openSession','getSessionSnapshot'].includes(method)?{projectId,sessionId,name:sessionId,messages:projectId==='Test1'?window.fixtureMessages:[],status:'idle',availableThinkingLevels:[],thinkingLevel:'medium'}:method==='getEntries'?{entries:[],leafId:null}:method==='listSessions'?{sessions:[]}:[];return {ok:true,value};})})};void 0;`);
    if(configureAgent)await web.executeJavaScript('('+configureAgent.toString()+')(window.revu.agent);void 0;');
    await web.executeJavaScript(chatBundle.outputFiles[0].text);
  };
};
