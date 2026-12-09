interface Bubble {
  key:string;
  element:HTMLElement;
}

const atBottom=(body:HTMLElement)=>body.scrollHeight-body.clientHeight-body.scrollTop<=1;

export class ChatBubbleNavigation {
  private cursor?:{key:string;top:number};
  paused=false;

  reset(){
    this.cursor=undefined;
    this.paused=false;
  }

  activeKey(body:HTMLElement){
    return this.cursor && Math.abs(body.scrollTop-this.cursor.top)<=1 ? this.cursor.key : undefined;
  }

  onScroll(body:HTMLElement){
    if(this.activeKey(body)!==undefined)return;
    this.cursor=undefined;
    this.paused=!atBottom(body);
  }

  resumeAtBottom(body:HTMLElement){
    if(atBottom(body))this.reset();
  }

  move(body:HTMLElement,bubbles:Bubble[],direction:-1|1){
    const active=this.activeKey(body);
    const index=active===undefined?-1:bubbles.findIndex(bubble=>bubble.key===active);
    const edge=body.getBoundingClientRect().top+body.clientTop+12;
    let target:Bubble|undefined;
    if(index>=0)target=bubbles[index+direction];
    else if(atBottom(body))target=direction===-1?bubbles.at(-1):undefined;
    else if(direction===1)target=bubbles.find(bubble=>bubble.element.getBoundingClientRect().top>edge+1);
    else{
      for(let i=bubbles.length-1;i>=0;i--){
        if(bubbles[i].element.getBoundingClientRect().top<edge-1){target=bubbles[i];break;}
      }
    }
    if(!target)return;
    body.scrollTo({top:body.scrollTop+target.element.getBoundingClientRect().top-edge,behavior:'instant'});
    // Several short bubbles can share the same (clamped) scroll position at the end.
    this.cursor={key:target.key,top:body.scrollTop};
    this.paused=direction===-1 || target!==bubbles.at(-1) || !atBottom(body);
    return target.key;
  }
}
