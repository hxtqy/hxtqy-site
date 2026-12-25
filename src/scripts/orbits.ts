const hero = document.querySelector<HTMLElement>('[data-hero]');
if (hero) {
  const sky = hero.querySelector<HTMLElement>('.sky')!;
  const orbits = hero.querySelector<HTMLElement>('.ephemeris')!;
  const control = hero.querySelector<HTMLButtonElement>('.resonate')!;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const reduced = () => motion.matches || new URLSearchParams(location.search).get('reduced') === '1';
  const sync = () => {
    control.hidden = reduced();
    hero.classList.toggle('moving', !reduced());
    hero.dispatchEvent(new Event('iris-motion'));
  };
  // The first part of travel enlarges the frame. The rest opens the
  // armillary rings and finally releases the iris particles.
  const opening = hero.closest<HTMLElement>('.opening')!;
  const frame = hero.querySelector<HTMLElement>('.viewport')!;
  const stage = hero.querySelector<HTMLElement>('.hero__stage')!;
  let scheduled = false;
  function updateTravel() {
    scheduled = false;
    const h = hero!;
    const rect = opening.getBoundingClientRect();
    const distance = Math.max(1, rect.height - h.clientHeight * .47);
    const t = reduced() ? 0 : Math.max(0,Math.min(1,-rect.top / distance));
    const open = Math.min(1,t * 2.3);
    h.dataset.travel = t.toFixed(4);
    h.classList.toggle('departing', t > .32);
    frame.style.transform = 'scale('+(1+.08*open)+')';
    stage.style.transform = 'scale('+(1+t*t*.85)+')';
    h.style.setProperty('--retreat', String(Math.max(0,1-t*3)));
  }
  function queueTravel(){
    if (!scheduled) requestAnimationFrame(updateTravel);
    scheduled = true;
  }
  sync();
  updateTravel();
  window.addEventListener('scroll',queueTravel,{passive:true});
  window.addEventListener('resize',queueTravel);
  motion.addEventListener('change',queueTravel);
  motion.addEventListener('change', sync);
  let seed = 42;
  const random = () => ((seed = Math.imul(seed, 16807) >>> 0) / 4294967296);
  for(let i=0;i<98;i++){
    const star = document.createElement('i');
    star.style.cssText = `left:${random()*100}%;top:${random()*100}%;--delay:-${random()*9}s;--size:${i%11===0?3:1.4}px`;
    sky.append(star);
  }
  new IntersectionObserver(([entry])=>hero.classList.toggle('in-view',entry.isIntersecting)).observe(hero);
  hero.addEventListener('click',e=>{
    if(reduced() || !(e.target instanceof Element) || !frame.contains(e.target) || (e.target.closest('a,button') && !control.contains(e.target))) return;
    if(control.contains(e.target)) hero.dispatchEvent(new Event('iris-pulse'));
    orbits.getAnimations({subtree:true}).filter(a => !(a instanceof CSSAnimation)).forEach(a=>a.cancel());
    orbits.animate([{scale:'.32',opacity:0},{opacity:.9,offset:.45},{scale:'1.48',opacity:0}],
      {duration:1450,easing:'cubic-bezier(.2,.62,.3,1)',pseudoElement:'::after'});
  });
}
