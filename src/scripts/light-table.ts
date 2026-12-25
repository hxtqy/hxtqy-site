import { ray, wall } from '../lib/optics';

function mount(table:HTMLElement) {
  const get = <T extends Element>(selector:string) => table.querySelector<T>(selector)!;
  const glass = get<HTMLElement>('.glass');
  const img = get<HTMLImageElement>('img');
  const slider = get<HTMLInputElement>('input');
  const output = get<HTMLOutputElement>('output');
  const scan = get<HTMLButtonElement>('.scan');
  const trace = get<HTMLButtonElement>('.trace');
  const save = get<HTMLButtonElement>('.print');
  const status = get<HTMLElement>('[role=status]');
  const choices = table.querySelectorAll<HTMLButtonElement>('[data-n]');
  const path = get<SVGGElement>('.paths');
  const previous = get<SVGPathElement>('.previous');
  const outgoing = get<SVGPathElement>('.outgoing');
  const bounce = get<SVGCircleElement>('.bounce');
  const focus = get<SVGGElement>('.focus');
  let n = Number(table.dataset.order);
  let degrees = Number(slider.value);
  let id = 0, direction = 1, last = 0, request = 0;
  const xy = ({x,y}:{x:number,y:number}) => (500*x)+' '+(500*y);

  function draw() {
    const t = degrees*Math.PI/180;
    const {p,q,focus:point} = ray(t,n);
    const chain = Array.from({length:n+1},(_,i)=>xy(wall(t,i)));
    previous.setAttribute('d','M'+chain.join(' L'));
    outgoing.setAttribute('d','M'+xy(p)+' L'+xy(q));
    bounce.setAttribute('cx',String(500*p.x));
    bounce.setAttribute('cy',String(500*p.y));
    focus.setAttribute('transform','translate('+xy(point)+')');
    slider.value = String(degrees);
    output.value = slider.value+'°';
  }
  function show(visible:boolean) {
    path.style.visibility=visible?'visible':'hidden';
    trace.ariaPressed=String(visible);
    trace.textContent=visible?'隐藏光路':'显示光路';
  }
  function pause(){
    cancelAnimationFrame(id);
    id=0;
    scan.ariaPressed='false';
    scan.textContent='▷　扫过圆镜';
  }
  save.onclick=async()=>{
    pause();
    save.disabled=true;
    status.textContent='';
    try {
      const args=[img.src,n,Number(slider.value),trace.ariaPressed==='true'] as const;
      const {printLight}=await import('./print-light');
      await printLight(...args);
    } catch {
      status.textContent='生成图片失败，请重试。';
    } finally {
      save.disabled=false;
    }
  };
  function animate(now:number){
    degrees += direction * .023 * Math.min(60,now-last);
    if(Math.abs(degrees)>=86) {
      degrees=Math.sign(degrees)*86;
      direction=-Math.sign(degrees);
    }
    last=now;
    draw();
    id=requestAnimationFrame(animate);
  }
  scan.onclick=()=>{
    if(id) return pause();
    show(true);
    scan.textContent='Ⅱ　暂停扫描';
    scan.ariaPressed='true';
    last=performance.now();
    id=requestAnimationFrame(animate);
  };
  trace.onclick=()=>{pause();show(trace.ariaPressed!=='true')};
  slider.oninput=()=>{pause();show(true);degrees=Number(slider.value);draw()};
  choices.forEach(button=>button.onclick=async()=>{
    const serial=++request;
    const next = Number(button.dataset.n);
    if(next===n) return;
    const preload = new Image();
    preload.src='/optics/return-'+next+'.webp';
    status.textContent='';
    try {await preload.decode()} catch {
      if(serial===request) status.textContent='图像加载失败，请重试。';
      return;
    }
    if(serial!==request) return;
    n=next;
    img.src=preload.src;
    choices.forEach(el=>el.ariaPressed=String(el===button));
    draw();
  });
  function locate(event:PointerEvent) {
    const rect = img.getBoundingClientRect();
    slider.value=String(172*(event.clientX-rect.left)/rect.width-86);
    slider.dispatchEvent(new Event('input'));
  }
  glass.onpointerdown=e=>{glass.setPointerCapture(e.pointerId);locate(e)};
  glass.onpointermove=e=>{if(glass.hasPointerCapture(e.pointerId)) locate(e)};
  new IntersectionObserver(([entry])=>{if(!entry.isIntersecting)pause()}).observe(table);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)pause()});
  draw();
  path.removeAttribute('visibility');
  get<HTMLElement>('.controls').hidden=false;
}
document.querySelectorAll<HTMLElement>('.light-table').forEach(mount);
