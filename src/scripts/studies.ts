const board = document.querySelector<HTMLElement>('.maze')!;
const svg = board.querySelector<SVGSVGElement>('.table')!;
const walls: number[][] = JSON.parse(svg.dataset.walls!);
const ray = svg.querySelector<SVGPolylineElement>('#ray')!;
const hits = svg.querySelector('#hits')!;
const angle = board.querySelector('input')!;
const lens = document.querySelector<HTMLElement>('.lens')!;
const mix = lens.querySelector('input')!;

// A small optical sketch, independent of the Qt simulation. The shortest
// positive distance to a wall face gives the next specular reflection.
function drawBeam() {
  const a = Number(angle.value);
  let x=79, y=416, dx=Math.cos(a*Math.PI/180), dy=-Math.sin(a*Math.PI/180);
  const chain = [[x,y]];
  for(let bounce=0; bounce<6; bounce++){
    let t = Infinity, flipX = false, flipY = false;
    function consider(distance:number, vertical:boolean) {
      if(distance<.0001 || distance>t+.0001) return;
      if(distance<t-.0001) flipX=flipY=false;
      t=distance;
      if(vertical) flipX=true;
      else flipY=true;
    }
    for(const [l,top,w,h] of walls) {
      const tx=((dx>0?l:l+w)-x)/dx, ty=((dy>0?top:top+h)-y)/dy;
      if(y+tx*dy>=top-.0001 && y+tx*dy<=top+h+.0001) consider(tx,true);
      if(x+ty*dx>=l-.0001 && x+ty*dx<=l+w+.0001) consider(ty,false);
    }
    if(!Number.isFinite(t)) break;
    x+=dx*t; y+=dy*t;
    chain.push([x,y]);
    if(flipX) dx=-dx;
    if(flipY) dy=-dy;
  }
  ray.setAttribute('points',chain.map(p=>p.join(',')).join(' '));
  hits.replaceChildren(...chain.slice(1).map(([x,y])=>{
    const star = document.createElementNS('http://www.w3.org/2000/svg','path');
    star.setAttribute('transform',`translate(${x} ${y})`);
    star.setAttribute('d','M0 -20 3 -3 20 0 3 3 0 20 -3 3 -20 0 -3 -3Z');
    return star;
  }));
  svg.querySelector('#barrel')!.setAttribute('transform',`rotate(${-a})`);
  board.querySelector('output')!.value=a+'°';
}

const swap=board.querySelector('button')!;
const shot=board.querySelector('img')!;
swap.onclick=()=>{
  shot.hidden=!shot.hidden;
  board.classList.toggle('is-shot',!shot.hidden);
  swap.setAttribute('aria-pressed',String(!shot.hidden));
  swap.textContent=shot.hidden?'查看实机 ↗':'返回光路 ↙';
};
angle.oninput=drawBeam;
drawBeam();
function slice() {lens.style.setProperty('--split',mix.value+'%')}
mix.oninput=slice;
board.closest('.diptych')!.classList.add('interactive');
slice();
for(const poster of [board,lens]){
  function track(e:PointerEvent){
    if((e.target as Element).closest('button,label') || !shot.hidden && poster===board)return;
    const rect=poster.getBoundingClientRect();
    if(poster===lens){
      mix.value=String((e.clientX-rect.left)*100/rect.width);
      slice();
    }else{
      const point=new DOMPoint(e.clientX,e.clientY).matrixTransform(svg.getScreenCTM()!.inverse());
      angle.value=String(Math.atan2(416-point.y,point.x-79)*180/Math.PI);
      drawBeam();
    }
  }
  poster.onpointerdown=track;
  poster.onpointermove=e=>{if(e.buttons===1)track(e)};
}
