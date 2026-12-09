import assert from 'node:assert/strict';
import test from 'node:test';
import {ChatBubbleNavigation} from '../src/chatBubbleNavigation';

function transcript(offsets:number[],height=1000){
  const body={
    scrollHeight:height,clientHeight:300,clientTop:0,scrollTop:0,
    getBoundingClientRect:()=>({top:40}),
    scrollTo({top,behavior}:ScrollToOptions){
      assert.equal(behavior,'instant');
      this.scrollTop=Math.max(0,Math.min(top??0,this.scrollHeight-this.clientHeight));
    },
  };
  const users=offsets.map((offset,i)=>({
    key:String(i),element:{getBoundingClientRect:()=>({top:40+offset-body.scrollTop})} as HTMLElement,
  }));
  const navigation=new ChatBubbleNavigation(),viewport=body as unknown as HTMLElement;
  return {body,navigation,up:()=>navigation.move(viewport,users,-1),down:()=>navigation.move(viewport,users,1),
    scroll:(top:number)=>{body.scrollTop=top;navigation.onScroll(viewport);}};
}

test('short final user bubbles remain individually reachable at the same scroll position',()=>{
  const {body,up,down,scroll,navigation}=transcript([60,520,800,900]);
  scroll(700);
  assert.equal(down(),undefined);
  assert.equal(up(),'3');
  assert.equal(body.scrollTop,700);
  assert.equal(up(),'2');
  assert.equal(body.scrollTop,700);
  assert.equal(up(),'1');
  assert.equal(body.scrollTop,508);
  assert.equal(up(),'0');
  assert.equal(up(),undefined);
  assert.equal(body.scrollTop,48);
  assert.equal(down(),'1');
  assert.equal(down(),'2');
  assert.equal(navigation.paused,true);
  assert.equal(down(),'3');
  assert.equal(navigation.paused,false);
});

test('after manual scrolling, navigation starts at the viewport and following resumes at the bottom',()=>{
  const {body,up,down,scroll,navigation}=transcript([40,250,600]);
  scroll(400);
  assert.equal(navigation.paused,true);
  assert.equal(up(),'1');
  assert.equal(navigation.paused,true);
  scroll(80);
  assert.equal(down(),'1');
  scroll(700);
  assert.equal(navigation.paused,false);
  assert.equal(up(),'2');
  assert.equal(body.scrollTop,588);
  assert.equal(down(),undefined);
  assert.equal(navigation.paused,true);
  navigation.reset();
  assert.equal(navigation.paused,false);
});
