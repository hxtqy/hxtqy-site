import { wall, ray } from '../lib/optics';

// Render at print resolution independently of viewport size and device DPI.
export async function printLight(src:string, order:number, degrees:number, visible:boolean) {
  const image = new Image();
  image.src=src;
  await image.decode();
  const paper = document.createElement('canvas');
  paper.width=1600;
  paper.height=2000;
  const c=paper.getContext('2d')!;
  const ink='#f0f1f5', gold='#ffcc89';
  c.fillStyle='#060c18';
  c.fillRect(0,0,1600,2000);
  c.fillStyle=ink;
  c.font='600 60px "Public Sans Variable", Arial, sans-serif';
  c.fillText('hxtqy.',92,128);
  c.textAlign='right';
  c.font='30px "IBM Plex Mono", monospace';
  c.fillText('OPTICAL STUDIES    /    0'+order,1508,122);
  c.save();
  c.translate(800,963);
  const circle=(x:number,y:number,r:number,color:string,width=0)=>{
    c.beginPath();
    c.arc(x,y,r,0,Math.PI*2);
    if(width){c.lineWidth=width;c.strokeStyle=color;c.stroke()}
    else{c.fillStyle=color;c.fill()}
  };
  c.save();
  circle(0,0,658,ink);
  c.clip();
  c.drawImage(image,-661,-661,1322,1322);
  c.restore();
  circle(0,0,658,'#bdcfea',1.6);
  circle(0,0,736,'#51617a',1);
  for(let i=0; i<180; i++) {
    c.fillStyle = i%15===0?gold:'#a7bad0';
    c.fillRect(-1,674,2,i%15===0?54:i%5===0?29:12);
    c.rotate(Math.PI/90);
  }
  if(visible){
    const a=degrees*Math.PI/180;
    const {p,q,focus}=ray(a,order);
    c.lineWidth=2.6;
    c.strokeStyle=ink;
    c.setLineDash([9,11]);
    c.beginPath();
    for(let i=0;i<=order;i++){
      const pt=wall(a,i);
      c.lineTo(pt.x*658,-pt.y*658);
    }
    c.stroke();
    c.setLineDash([]);
    c.beginPath();
    c.moveTo(p.x*658,-p.y*658);
    c.lineTo(q.x*658,-q.y*658);
    c.stroke();
    circle(p.x*658,-p.y*658,10,ink);
    circle(focus.x*658,-focus.y*658,19,'#09101f',6);
    circle(focus.x*658,-focus.y*658,19,ink,3);
    circle(focus.x*658,-focus.y*658,6,ink);
  }
  c.restore();
  c.fillStyle='#53647e';
  c.fillRect(92,1766,1416,2);
  c.fillStyle=ink;
  c.textAlign='left';
  c.font='88px "SimSun", serif';
  c.fillText('杯底有光',90,1904);
  c.font='29px "IBM Plex Mono", monospace';
  c.textAlign='right';
  c.fillStyle=gold;
  c.fillText('REFLECTION 0'+order+(visible?'     θ = '+degrees+'°':''),1508,1851);
  c.fillStyle=ink;
  c.fillText('30,000 RAYS     /     HXTQY.COM',1508,1906);
  const blob = await new Promise<Blob|null>(resolve=>paper.toBlob(resolve,'image/png'));
  if(!blob) throw new Error('Image export failed');
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);
  a.download='hxtqy-light-'+order+(visible?'-'+degrees+'deg':'')+'.png';
  a.click();
  window.setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}
