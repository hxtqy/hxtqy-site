// node --test tools/optics.test.mjs (Node 24)
import test from 'node:test';
import assert from 'node:assert/strict';
import { wall, ray } from '../src/lib/optics.ts';

function close(a,b){
  assert.ok(Math.abs(a-b)<1e-7,`${a} != ${b}`);
}

test('mirror law and envelope for all four reflections',()=>{
  for(let n=1;n<=4;n++) for(let v=-86;v<=86;v+=.5) {
    const a=v*Math.PI/180;
    const {p,q,focus}=ray(a,n);
    const prev=wall(a,n-1);
    const x=p.x-prev.x,y=p.y-prev.y;
    close(p.x*p.x+p.y*p.y,1);
    const projection=x*p.x+y*p.y;
    close(x-2*projection*p.x,q.x-p.x);
    close(y-2*projection*p.y,q.y-p.y);
    const h=1e-6, left=ray(a-h,n).focus, right=ray(a+h,n).focus;
    close(((right.x-left.x)*(q.y-p.y)-(right.y-left.y)*(q.x-p.x))/(2*h),0);
    if(n===1){
      close(focus.x,(3*Math.cos(a)-Math.cos(3*a))/4);
      close(focus.y,(3*Math.sin(a)-Math.sin(3*a))/4);
    }
  }
});
