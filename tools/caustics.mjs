// Regenerate the four static plates with Node 24: node tools/caustics.mjs
// Integrate the length of rays in a linear RGB buffer before tone mapping.
// Geometry is specular. Blue/gold encode the impact parameter, not wavelength.
import sharp from 'sharp';
import { ray } from '../src/lib/optics.ts';
import { fileURLToPath } from 'node:url';
const size = 1440, r = size / 2 - 3, center = size / 2;
const samples = 30000;
const { cos, sin, PI, exp, sqrt } = Math;
for (let order=1;order<=4;order++) {
  const data = new Float32Array(size*size*3);
  let seed = order*59;
  function random(){ seed = seed*16807 % 2147483647; return seed/2147483647; }
  for(let i=0; i<samples; i++) {
    const t = PI*((i+random())/samples - .5);
    const {p,q} = ray(t,order);
    const steps = Math.ceil(2*cos(t)*r*1.2);
    const dx=(q.x-p.x)*r/steps, dy=(p.y-q.y)*r/steps;
    const weight = .021*cos(t)*(.68+.28*cos(28*t)+.16*sin(93*t)+.1*cos(212*t)) * (i%137===0 ? 68 : 1);
    const amber = .5+.5*Math.tanh(5*sin(3*t+.65));
    const red = weight*(.064+amber*1.84), green = weight*(.55+amber*.18), blue = weight*(1.72-amber*1.61);
    let x=center+p.x*r, y=center-p.y*r;
    for(let j=0;j<steps;j++,x+=dx,y+=dy) {
      let idx=((x|0)+(y|0)*size)*3;
      data[idx]+=red;
      data[idx+1]+=green;
      data[idx+2]+=blue;
    }
  }
  const rgb=Buffer.alloc(size*size*3);
  for(let j=0;j<size;j++) for(let i=0;i<size;i++){
    const x=(i-center)/r,y=(j-center)/r,d=sqrt(x*x+y*y);
    const edge = exp(-Math.abs(1-d)*125);
    const dust=random()>.99925 ? random()*.4 : 0;
    const grain=(random()-.5)*5;
    const idx=3*(i+j*size);
    for(let channel=0;channel<3;channel++){
      const z = data[idx+channel] * .69 + edge*(.09+.1*channel) + dust;
      rgb[idx+channel]=Math.min(255,Math.max(0,6+channel*5+grain+250*(1-exp(-z))));
    }
  }
  const image=sharp(rgb,{raw:{width:size,height:size,channels:3}});
  const halo=await image.clone().blur(13).linear(.34,0).png().toBuffer();
  await image.composite([{input:halo,blend:'screen'}]).webp({quality:90})
    .toFile(fileURLToPath(new URL('../public/optics/return-'+order+'.webp',import.meta.url)));
}
