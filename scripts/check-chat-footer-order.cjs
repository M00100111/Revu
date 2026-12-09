const assert=require('node:assert/strict');

module.exports=async function checkChatFooterOrder({loadChat,evaluate}){
  const assistant=(stopReason,...content)=>({role:'assistant',stopReason,content});
  const text=value=>({type:'text',text:value});
  const call=(id,name,args)=>({type:'toolCall',id,name,arguments:args});
  const result=(id,name)=>({role:'toolResult',toolCallId:id,toolName:name,content:[text('tool output '+id)],isError:false});
  const manual=(command,excludeFromContext=false)=>({role:'bashExecution',command,output:'manual output '+command,excludeFromContext,exitCode:0});
  const messages=[
    {role:'user',content:'Run checks'},
    assistant('toolUse',text('First **check**'),call('shell1','bash',{command:'pwd'})),
    result('shell1','bash'),
    manual('echo one'),
    assistant('toolUse',text('Second check'),call('read1','read',{path:'README.md'})),
    result('read1','read'),
    assistant('stop'),
    manual('echo two',true),
    {role:'user',content:'Run until interrupted'},
    assistant('toolUse',text('Before interruption'),call('shell2','bash',{command:'git status'})),
    result('shell2','bash'),
    manual('echo three',true),
    assistant('toolUse',{type:'thinking',thinking:'Inspect file'},call('read2','read',{path:'package.json'})),
    result('read2','read'),
    assistant('aborted'),
    {role:'user',content:'Only run the tool'},
    assistant('toolUse',call('shell3','bash',{command:'pwd'})),
    result('shell3','bash'),
    assistant('stop'),
    manual('echo four'),
    {role:'custom',customType:'Post-run note',content:[text('Independent extension note')],display:true},
  ].map((message,i)=>({...message,timestamp:i+1}));
  await loadChat(false,messages,()=>{window.copiedAnswers=[];window.revu.copyText=async value=>{window.copiedAnswers.push(value);return true;};});
  const actual=await evaluate(`
    return [...document.querySelectorAll('.agent-run')].map(run=>[...run.querySelectorAll(
      '.agent-answer-part,.agent-thinking,.agent-tool,.agent-response-footer,.agent-bash-message,.agent-special-message'
    )].map(item=>{
      if(item.matches('.agent-thinking'))return 'thinking';
      if(item.matches('.agent-answer-part'))return item.textContent.trim();
      if(item.matches('.agent-tool'))return item.querySelector('.agent-tool-head > span').textContent;
      if(item.matches('.agent-response-footer'))return item.querySelector('.agent-stop-reason').textContent;
      if(item.matches('.agent-special-message'))return item.querySelector('summary strong').textContent;
      return item.querySelector('.agent-bash-head strong').textContent+' '+item.querySelector('.agent-bash-head code').textContent;
    }));
  `);
  assert.deepEqual(actual,[
    ['First check','bash','Second check','read','Done','!bash echo one','!!bash echo two'],
    ['Before interruption','bash','thinking','read','Aborted','!!bash echo three'],
    ['bash','Done','!bash echo four','Post-run note'],
  ],'each footer follows all assistant activity and precedes every manual Bash command in its run');
  assert.deepEqual(await evaluate(`
    for(const button of document.querySelectorAll('.agent-run [aria-label="Copy assistant message"]'))button.click();
    await wait();return window.copiedAnswers;
  `),['First **check**\n\nSecond check','Before interruption'],'each copy button copies the assistant text once without tool or manual Bash output');
};
