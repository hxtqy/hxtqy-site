import { BufferGeometry, Float32BufferAttribute, Mesh, ShaderMaterial, Group } from 'three';

// Flattened closed ribbon. The varying twist carries reflections around the rim.
function ribbon(radius: number, width: number, phase: number, fine: boolean) {
  const n = fine ? 256 : 144, m = fine ? 32 : 16;
  const pos: number[] = [], uv: number[] = [], indices: number[] = [];
  const { sin, cos, PI } = Math;
  for (let i = 0; i < n; i++) {
    const a = 2 * PI * i / n;
    const b = phase + a + .32 * sin(3 * a + phase);
    for (let j = 0; j < m; j++) {
      const t = 2 * PI * j / m;
      const x = width * cos(t), y = width * .34 * sin(t);
      const r = radius + x * cos(b) - y * sin(b);
      pos.push(r * cos(a), r * sin(a), x * sin(b) + y * cos(b));
      uv.push(cos(t), sin(t));
      const k = i * m, h = ((i + 1) % n) * m, l = (j + 1) % m;
      indices.push(k+j,h+j,k+l, k+l,h+j,h+l);
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

const vertexShader = `
  varying vec3 vN, vP;
  varying vec2 vEdge;
  void main(){
    vN = normalMatrix * normal;
    vP = (modelViewMatrix * vec4(position,1.)).xyz;
    vEdge = uv;
    gl_Position = projectionMatrix * vec4(vP,1.);
  }`;
const fragmentShader = `
  varying vec3 vN, vP;
  varying vec2 vEdge;
  uniform vec3 tint;
  uniform float flash, day;
  float strip(float x, float width, float blur) {
    return 1. - smoothstep(width, width+blur, abs(x));
  }
  void main(){
    vec3 n = normalize(vN);
    vec3 r = reflect(vec3(0.,0.,-1.), n);
    float g = r.y + .18*r.x + .14*sin(vP.x*2.+vP.y);
    float rim = pow(1.-abs(n.z), 3.);
    float panel = strip(g-.57,.07,.32) + .67*strip(g+.72,.02,.12);
    float seam = strip(g-.27,.006,.015) + .6*strip(g+.2,.009,.035);
    float metallic = .14 + .33*max(0.,r.y) + panel*.68 + .44*rim;
    float lumen = exp(-16.*pow(abs(r.x+.42),2.)) * (.2 + .8*max(r.z,0.));
    vec3 c = tint * metallic + vec3(.65,.81,1.)*(lumen + seam*.53);
    c += vec3(.35,.55,1.)*pow(abs(r.x),12.)*.38;
    c *= .65 + .35*smoothstep(1.1,2.5,length(vP.xy));
    c += day * .12 * tint;
    float aa = max(.015, fwidth(vEdge.x));
    float line = strip(abs(vEdge.x)-.89,.006,aa)*min(1.,.045/aa);
    c += vec3(1.,.68,.34) * (line*.43 + flash*(line+.5*rim+.1));
    gl_FragColor = vec4(c,1.);
  }`;

export function createOrrery(fine: boolean) {
  const root = new Group();
  const flash = {value: 0}, day = {value: 0};
  const specs = [
    [1.29,.047,.42,-.16, .22,.79,.85,.94],
    [1.49,.125,.56, .28,-.23,.18,.40,1.],
    [1.76,.025,.79, .23, .16,1.,.64,.28],
    [2.04,.185,.88,-.28,-.17,.51,.68,.87],
    [2.30,.047,.98,-.28, .13,.95,.68,.31],
    [2.65,.245,1.03,.26, .12,.08,.32,.94],
    [3.11,.15,1.11,.24,-.14,.64,.80,.98],
  ];
  const rings = specs.map(([radius,width,tilt,roll,speed,r,g,b],i) => {
    const mesh = new Mesh(ribbon(radius,width,i*1.3,fine),new ShaderMaterial({
      vertexShader, fragmentShader,
      uniforms: {tint:{value:[r,g,b]}, flash, day},
    }));
    root.add(mesh);
    return {mesh, tilt, roll, speed};
  });
  function step(time:number, x:number, y:number, pulse:number, travel:number, light:boolean) {
    flash.value = Math.exp(-pulse*3) * Math.sin(Math.min(1,pulse*1.8)*Math.PI);
    day.value = Number(light);
    rings.forEach(({mesh, tilt, roll, speed}, i) => {
      const sign = Math.sign(speed);
      const arc = Math.sin(.36*time+i);
      mesh.rotation.set(tilt + .058*arc + .15*y - travel*.19,
        x*.43 + .07*Math.sin(.23*time+i), roll + .055*arc + sign*(travel*.7+flash.value*.22), 'ZXY');
      mesh.rotateZ(time*speed + sign*travel*1.5);
      mesh.scale.setScalar(1 + flash.value*.065 + travel*.055*i);
    });
  }
  return {root,step,dispose(){
    rings.forEach(({mesh})=>{mesh.geometry.dispose();mesh.material.dispose()});
  }};
}
