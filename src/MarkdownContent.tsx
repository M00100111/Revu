import { useMemo } from 'react';
import { Marked, Renderer, type Token, type Tokens } from 'marked';
import {render as renderDiagram} from 'grok-mermaid';
import type {PiChatSettings} from '../shared/piTypes';
import {codeReferenceLabel,type CodeReference} from '../shared/codePins';

const escapeHtml=(value:string)=>value.replace(/[&<>"']/g,character=>({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;',
}[character]!));
const safeHref=(value:string)=>{
  try{const url=new URL(value);return url.protocol==='http:'||url.protocol==='https:'||url.protocol==='mailto:'?value:undefined;}
  catch{return undefined;}
};
function linkLabelText(tokens:Token[]):string|undefined{
  let label='';
  for(const token of tokens){
    if(token.type==='text'||token.type==='escape'||token.type==='codespan')label+=token.text;
    else if(token.type==='strong'||token.type==='em'||token.type==='del'){
      const nested=token.tokens&&linkLabelText(token.tokens);if(nested===undefined)return undefined;
      label+=nested;
    }else return undefined;
  }
  return label;
}
function matchCodeReference({href,tokens}:Tokens.Link,available:ReadonlyMap<string,CodeReference>){
  const reference=available.get(href);
  if(reference&&linkLabelText(tokens)===codeReferenceLabel(reference))return reference;
  return undefined;
}
function diagramHtml(token:Tokens.Code,streaming:boolean){
  if(token.lang?.trim().split(/\s+/,1)[0]?.toLowerCase()!=='mermaid')return;
  const art=renderDiagram(token.text);
  if(!art||(!streaming&&art.warnings.length))return;
  return '<pre class="agent-mermaid"><code>'+escapeHtml(art.plain.join('\n'))+'</code></pre>';
}
const markdownFor=(references?:CodeReference[],diagrams=false)=>{
  const byHref=new Map(references?.map(reference=>[reference.href,reference]));
  const renderer=new Renderer();
  if(diagrams)renderer.code=function(token){return diagramHtml(token,false)??Renderer.prototype.code.call(this,token);};
  renderer.html=({text})=>escapeHtml(text);
  renderer.link=function(link){
    const {href,title,tokens}=link;
    const ref=matchCodeReference(link,byHref);
    if(ref){
      const location=`${ref.path}#L${ref.startLine}${ref.endLine===ref.startLine?'':'-L'+ref.endLine}${ref.revision?' · '+ref.revision.slice(0,7):''}`;
      return `<a class="agent-code-reference" href="${escapeHtml(href)}" title="${escapeHtml(location)}">${escapeHtml(codeReferenceLabel(ref))}</a>`;
    }
    const label=this.parser.parseInline(tokens);
    if(references&&/^revu-code:/i.test(href))return `<span>${label} (Invalid code reference)</span>`;
    const safe=safeHref(href);
    if(!safe)return `<span>${label}</span>`;
    return `<a href="${escapeHtml(safe)}"${title?` title="${escapeHtml(title)}"`:''} target="_blank" rel="noreferrer">${label}</a>`;
  };
  renderer.image=({text})=>`<span class="agent-markdown-image">[Image: ${escapeHtml(text)}]</span>`;
  return new Marked({gfm:true,breaks:true,renderer});
};
const markdown=markdownFor();
const markdownWithoutReferences=markdownFor([]);

export function renderMarkdown(value:string,references?:CodeReference[],mode:PiChatSettings['mermaid']='off',streaming=false){
  if(streaming){
    if(mode!=='streaming'||!value.toLowerCase().includes('mermaid'))return escapeHtml(value);
    return markdown.lexer(value).map(token=>(token.type==='code'?diagramHtml(token as Tokens.Code,true):undefined)??escapeHtml(token.raw)).join('');
  }
  const parser=mode!=='off'||references?.length?markdownFor(references,mode!=='off'):references?markdownWithoutReferences:markdown;
  return parser.parse(value,{async:false});
}
export function linkedCodeReferences(text:string,available:ReadonlyMap<string,CodeReference>){
  const found=new Map<string,CodeReference>();
  if(available.size&&text.includes('revu-code:'))markdown.walkTokens(markdown.lexer(text),token=>{
    if(token.type==='link'){
      const reference=matchCodeReference(token as Tokens.Link,available);if(reference)found.set(reference.href,reference);
    }
  });
  return [...found.values()];
}

export default function MarkdownContent({text,references,onCodeReference,mermaid,streaming=false}:{text:string;references?:CodeReference[];onCodeReference?:(reference:CodeReference)=>void;mermaid?:PiChatSettings['mermaid'];streaming?:boolean}){
  const html=useMemo(()=>renderMarkdown(text,references,mermaid,streaming),[text,references,mermaid,streaming]);
  return <div className={streaming?'agent-answer source streaming':'agent-answer agent-markdown'} dangerouslySetInnerHTML={{__html:html}} onClick={event=>{
    const target=event.target as Element;const link=target.closest('a');if(!link||!event.currentTarget.contains(link))return;
    event.preventDefault();
    if(link.classList.contains('agent-code-reference')){
      const reference=references?.find(ref=>ref.href===link.getAttribute('href'));
      if(reference)onCodeReference?.(reference);
    }else void window.revu.openExternal(link.href);
  }}/>
}
