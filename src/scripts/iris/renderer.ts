/**
 * 粒子虹膜渲染器 （three.js · Points + 四层附加结构）
 *
 * 结构（4 个 draw call + 粒子）：
 *   haze     —— 球面虹膜纤维层（沿用 ?layers=haze 调试名）
 *   points   —— 虹膜条纹 / 瞳孔环 / 外圈刻度 / 尘埃
 *   limbus   —— 暗色角膜缘（法线混合，遮住粒子 → 真正的边界）
 *   pupil    —— 深色瞳孔实体（可平移、可扩张）
 *   catch    —— 角膜高光（加法混合）
 *
 * 空间约定（P0 修复的核心）：
 *   指针先换算到 **对象空间**（减去 points.position），再写进 uPointer；
 *   着色器里的 p 就是对象空间，两者同空间比较，不再有 0.12 的纵向偏移。
 *
 * 凝视（P0）：
 *   follow / wander / return 三态 + saccade（眼跳）与 fixation（凝视停留）。
 *   眼跳时长按 D = 20 + 2·A(deg) 计算，下限 90ms。
 *
 * 主题（P1）：
 *   昼夜共用同一份几何；切换只改 uniform 与 material.blending（需要 needsUpdate），
 *   不重建 geometry / renderer，也不重置凝视状态。
 */
import {
  AdditiveBlending,
  BufferGeometry,
  Color,
  Texture,
  Float32BufferAttribute,
  Mesh,
  NormalBlending,
  OrthographicCamera,
  PlaneGeometry,
  Points,
  Scene,
  ShaderMaterial,
  WebGLRenderer,
} from 'three';
import { createOrrery } from './orrery';
type Tier = 'high' | 'mid' | 'low';
export type IrisTheme = 'night' | 'day';

export interface IrisHandle {
  dispose: () => void;
  setTheme: (theme: IrisTheme) => void;
}

const TIER_CONFIG: Record<Tier, { count: number; dprCap: number }> = {
  high: { count: 34000, dprCap: 1.75 },
  mid: { count: 11000, dprCap: 1.4 },
  low: { count: 4500, dprCap: 1.35 },
};

const HALF_HEIGHT = 1.32;

/** 所有可调参数集中在这里，便于调参 */
export const IRIS_PARAMS = {
  maxGaze: 0.26, // 瞳孔最大位移（世界单位，R=1）
  gazeFollow: 0.965, // 角膜缘相对瞳孔的比例
  gazeIris: 0.94, // 条纹相对瞳孔的比例
  gazeHaze: 0.9,
  gazeDust: 0.35,
  lambdaFollow: 12, // 追踪阻尼
  lambdaSaccade: 32, // 眼跳阻尼
  lambdaReturn: 6,
  idleMs: 1400,
  fixMinMs: 800,
  fixMaxMs: 2000,
  fixLongChance: 0.12,
  fixLongMs: 2800,
  saccadeFloorMs: 90,
  saccadeMaxMs: 320,
  wanderRadiusMin: 0.35,
  wanderRadiusMax: 1.0,
  deadbandDeg: 1.6,
  microDriftDeg: 0.55,
  repelRadius: 0.42,
  repelStrength: 1.0,
  pupilRadius: 0.25,
  limbusInner: 0.972,
  limbusOuter: 1.02,
  catchOffset: { x: -0.127, y: 0.117 },
  catchRadius: 0.155,
};

/* ------------------------------------------------------------------ shaders */

const POINTS_VERTEX = /* glsl */ `
  uniform float uTime;
  uniform float uGalaxy;
  uniform float uFlash;
  uniform float uPixelRatio;
  uniform float uScale;
  uniform float uDilate;
  uniform float uProgress;
  uniform float uPointerStrength;
  uniform vec2  uGaze;
  uniform vec2  uPupilCenter;
  uniform float uPupilRadius;
  uniform vec2  uPointer;
  uniform float uMaxGaze;
  uniform float uIrisHeat;   // 0..1：夜=0.55，昼=0.25（噪声对比强度）
  uniform float uSizeScale;  // 昼间把点缩小，读成更细的"针刻"
  uniform float uHatch;      // 1 = 昼间针刻（径向短线），0 = 夜间圆点

  attribute float aSeed;
  attribute float aRing;
  attribute float aSize;

  varying float vAlpha;
  varying float vRadius;
  varying float vSeed;
  varying float vFiber;
  varying float vAngle;

  // 浅球面旋转：正交投影下把虹膜当作球面的一部分转动。
  // 极点（瞳孔中心）位移最大，越靠边缘位移越小 —— 这天然给出"差速"，
  // 且整块组织是刚体，不会出现"黑色小球离开原位"的残留。
  vec3 eyeRotate(vec2 p, vec2 g) {
    float r2 = min(1.0, dot(p, p));
    float z = sqrt(max(0.0, 1.0 - r2));
    vec2 gg = clamp(g, -0.45, 0.45);
    float cz = sqrt(max(0.0, 1.0 - dot(gg, gg)));
    vec3 q = vec3(p, z);
    q = vec3(q.x * cz + q.z * gg.x, q.y, -q.x * gg.x + q.z * cz);
    q = vec3(q.x, q.y * cz + q.z * gg.y, -q.y * gg.y + q.z * cz);
    return q;
  }

  // 便宜的 2D 值噪声（3 次 hash + 平滑插值）
  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }
  float fbm(vec2 p) {
    return vnoise(p) * 0.65 + vnoise(p * 2.03 + 17.3) * 0.35;
  }

  void main() {
    vec3 p = position;
    float r = length(p.xy);
    float theta = atan(p.y, p.x);

    // 1) 纤维纹理：极坐标噪声 → 径向抖动 / 明暗 / 粗细
    float n = fbm(vec2(r * 5.5, theta * 2.4));
    float fiber = smoothstep(0.35, 0.85, n);

    // 2) 缓慢自转：内圈快、外圈慢；刻度几乎不动
    float speed = 0.019 + 0.055 * (1.0 - clamp(r, 0.0, 1.0));
    float swirl = speed * uTime * (0.6 + aSeed * 0.8);
    if (aRing > 2.5) { swirl *= 0.1; }
    float c = cos(swirl);
    float s = sin(swirl);
    p = vec3(c * p.x - s * p.y, s * p.x + c * p.y, p.z);

    // 3) 刚体球面旋转：整块虹膜一起转，刻度（aRing>2.5）留在仪器上不动
    if (aRing < 2.5) {
      vec3 q = eyeRotate(p.xy, uGaze);
      p.xy = q.xy;
      float band = 1.0 - smoothstep(0.25, 0.76, r);
      p.xy += (p.xy - uPupilCenter) * uDilate * 0.12 * band;
      // 瞳孔是"洞"：洞心跟着瞳孔中心走，避免原位残留一圈组织
      float pd = length(p.xy - uPupilCenter);
      if (pd < uPupilRadius * 0.99 * (1. - uGalaxy)) {
        vAlpha = 0.0;
        gl_PointSize = 0.0;
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
      }
    }

    // 4) 指针扰动：径向 + 切向，滑动而不是"挖洞"
    vec2 d = p.xy - uPointer;
    float dist = length(d);
    float infl = smoothstep(0.42, 0.0, dist) * uPointerStrength;
    vec2 dir = normalize(d + vec2(0.0001));
    vec2 tang = vec2(-dir.y, dir.x);
    p.xy += (dir * 0.55 + tang * 0.7) * infl * 0.045;

    // 5) 呼吸 + 纤维抖动
    p.xy *= 1.0 + 0.0045 * sin(uTime * 0.45 + aSeed * 6.2831);
    p.xy += normalize(p.xy + vec2(0.0001)) * (n - 0.5) * 0.02 * uIrisHeat;

    // Differential rotation and a thin tilted disk. Keep the original
    // optical coordinates intact when the observer switches back.
    float orbit = 0.;
    if(uGalaxy > .001) {
      float grain = fract(aSeed*175.32);
      orbit = 1.95 * pow(aSeed, 1.06);
      float arc = 3.14159 * floor(fract(aSeed*23.19)*2.) +
          5.7*sqrt(orbit+.02) - uTime*(.06+.1/(orbit+.4)) +
          sin(theta*3.)*(.15+grain*.22) + .13*sin(24.*orbit);
      float haze = smoothstep(.48,1.,grain);
      arc += haze*theta;
      float kick = exp(-pow(abs(orbit - 2.2*uFlash)*4.,2.)) * .12;
      vec2 disk = vec2(cos(arc),sin(arc))*(orbit+kick);
      float tilt = .52 + uGaze.y*1.1;
      float depth = disk.y * sqrt(1.-tilt*tilt);
      disk.y = disk.y*tilt + sin(theta*9.)*(.024 + .17*haze);
      float phi = .32 + uGaze.x*1.2;
      disk = mat2(cos(phi),sin(phi),-sin(phi),cos(phi))*disk;
      disk += .16*uGaze + .06*infl*tang;
      float k = smoothstep(.0,.94,uGalaxy);
      p = mix(p,vec3(disk,depth),k);
      p.xy += sin(3.14159*k)*.27*vec2(cos(theta),sin(theta));
    }

    // 6) 滚动解构
    float jitter = sin(aSeed * 73.1) * 0.5 + 0.5;
    vec3 flow = vec3(p.x * 2.35 + (aSeed - 0.5) * 0.85, p.y * 0.2 + (jitter - 0.5) * 0.5 - 0.12, p.z * 1.4);
    p = mix(p, flow, smoothstep(0.0, 0.85, uProgress));

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;

    float sizeFactor = mix(1.0, 0.6, smoothstep(0.15, 0.9, uProgress));
    gl_PointSize = clamp(aSize * uScale * uPixelRatio * uSizeScale * sizeFactor * (0.75 + 0.6 * fiber), 1.0, 14.0 * uPixelRatio);

    float star = fract(912.17*aSeed);
    float scale = (1.95+3.8*pow(star,22.))*(1.+.23*p.z);
    gl_PointSize = mix(gl_PointSize, scale*uPixelRatio, uGalaxy);
    vRadius = mix(r,orbit*.63,uGalaxy);
    vSeed = aSeed;
    vFiber = fiber;
    vAngle = atan(uPupilCenter.y - p.y, p.x - uPupilCenter.x);

    float fadeOut = 1.0 - smoothstep(0.58, 0.98, uProgress);
    float inner = 1.0 - smoothstep(0.45, 1.25, r);
    vAlpha = fadeOut * mix(0.2, 1.0, inner) * (0.55 + 0.45 * aSeed) * (0.35 + 1.15 * fiber);
    vAlpha *= 1.0 + 0.4 * smoothstep(0.72, 0.96, r);
    if (aRing > 1.5 && aRing < 2.5) { vAlpha *= 0.4 * mix(1.0, 0.25, uHatch); }   // 尘埃
    if (uHatch > 0.5) {
      float thinning = fract(aSeed * 17.31);
      if (thinning < 0.32) { vAlpha *= 0.15; }
      else { vAlpha *= 1.35; }
    }
    if (aRing > 2.5) { vAlpha *= 0.9; }                  // 刻度
    if (aRing > 0.5 && aRing < 1.5) { vAlpha *= 0.4; }
    vAlpha = mix(vAlpha,fadeOut*(.55+1.5*star)*(.6+.4*sin(aSeed*93.+uTime)),uGalaxy);  // 瞳孔环：压暗，避免"亮甜甜圈"
  }
`;

const POINTS_FRAGMENT = /* glsl */ `
  uniform float uGalaxy;
  uniform vec3  uColorCore;
  uniform vec3  uColorMid;
  uniform vec3  uColorOuter;
  uniform float uTime;
  uniform float uOpacity;

  varying float vAlpha;
  varying float vRadius;
  varying float vSeed;
  varying float vFiber;
  varying float vAngle;
  uniform float uHatch;

  void main() {
    vec2 uv = gl_PointCoord - 0.5;
    // 昼间：把圆点沿径向拉长成短线（针刻/雕版），夜间保持圆点
    float ca = cos(-vAngle);
    float sa = sin(-vAngle);
    vec2 ruv = vec2(ca * uv.x - sa * uv.y, sa * uv.x + ca * uv.y);
    float band = smoothstep(0.25, 0.95, vRadius);
    float hx = mix(0.30, 0.58, band);
    float hy = mix(2.5, 1.45, band);
    ruv.x *= mix(1.0, hx, uHatch);
    ruv.y *= mix(1.0, hy, uHatch);
    float d = length(ruv);
    if (d > 0.5) { discard; }

    float sprite = smoothstep(0.5, 0.0, d);
    vec3 color = mix(uColorCore, uColorMid, smoothstep(0.14, 0.5, vRadius));
    color = mix(color, uColorOuter, smoothstep(0.62, 1.02, vRadius));
    color *= 0.85 + 0.35 * vFiber;
    vec3 starlight = mix(vec3(1.0,.65,.25),vec3(.18,.5,1.),
      smoothstep(.13,.47,vRadius+.1*sin(90.*vSeed)));
    starlight += vec3(.4,.35,.21)*pow(fract(vSeed*912.17),6.);
    color = mix(color,starlight,uGalaxy*(1.-.72*uHatch));
    float twinkle = 0.9 + 0.1 * sin(vSeed * 41.0 + uTime * 1.4);
    gl_FragColor = vec4(color, sprite * vAlpha * twinkle * uOpacity);
  }
`;

/** 圆盘 / 环 / 光斑共用的平面着色器：vUv ∈ [0,1] → 局部坐标 [-1,1] */
const MESH_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// 将屏幕位置反投影到 POINTS_VERTEX 中的同一浅球面，以免注视时纤维滑动。
// eyeRotate 的两轴共用 cz，故以原始 z 为未知量求解 |origin + ray*z|² = 1。
const IRIS_FRAGMENT = /* glsl */ `
  uniform float uGalaxy;
  uniform sampler2D uFibres;
  uniform float uFlash;
  uniform vec2 uGaze;
  uniform float uHatch;
  uniform float uTime;
  uniform float uDilate;
  uniform float uProgress;
  varying vec2 vUv;

  vec2 unprojectEye(vec2 p, vec2 g) {
    float c = sqrt(1.0 - dot(g, g));
    float x = p.x / c;
    vec3 origin = vec3(x, (p.y + g.x * g.y * x) / c, 0.0);
    vec3 ray = vec3(-g.x / c, -g.y * (1.0 + g.x * g.x / (c * c)), 1.0);
    float a = dot(ray, ray);
    float b = dot(origin, ray);
    float z = (sqrt(max(0.0, b*b - a * (dot(origin, origin) - 1.0))) - b) / a;
    return origin.xy + z * ray.xy;
  }

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float edge = length(p);
    if (edge > 1.0) discard;
    vec2 q = unprojectEye(p, uGaze);
    float r = length(q);
    float inner = 1.0 - smoothstep(0.25, 0.76, r);
    q *= 1.0 - 0.115 * uDilate * inner;
    vec3 colour = texture2D(uFibres, 0.5 + 0.5 * q).rgb;
    // A wave follows the existing spherical coordinates, including the gaze.
    float front = 0.16 + 1.16 * (1.0 - exp(-2.1 * uFlash));
    float delta = r - front + .007 * sin(53.0 * r + q.y * 16.0);
    float pulse = exp(-delta * delta * 360.0) * (1.0 - smoothstep(.68, 1.25, uFlash));
    float glint = pow(max(0.0, dot(q / max(r,.001), vec2(cos(uTime*.34), sin(uTime*.34)))), 20.);
    colour *= 1.0 + .24 * glint + .85 * pulse;
    colour += vec3(.18,.37,.45) * pulse * smoothstep(.02,.5,colour.g);
    float light = dot(colour, vec3(0.32, 0.54, 0.14));
    float breath = sin(uTime * 0.85 - 6.0 * r + 3.0 * q.x);
    float falloff = (1.0 - smoothstep(0.78, 0.985, edge)) *
                    (1.0 - smoothstep(0.03, 0.51, uProgress));
    if(uGalaxy > 0.){
      vec2 off = p-.16*uGaze;
      float core = exp(-9.*length(off)) + .12*exp(-3.*length(off));
      vec3 glow = vec3(1.,.57,.27)*core;
      glow += vec3(.024,.055,.11)*exp(-3.*abs(off.y-.31*off.x));
      colour = mix(colour,glow,uGalaxy);
      light = mix(light,core,uGalaxy);
    }
    // 昼间按亮度落墨，保留纸底。夜间用纤维本色，压暗上缘。
    if (uHatch > 0.5) {
      float amber = smoothstep(-0.18, 0.24, colour.r - colour.b);
      vec3 ink = mix(vec3(0.065, 0.125, 0.145), vec3(0.43, 0.21, 0.038), amber);
      gl_FragColor = vec4(ink, min(0.96, light * 1.58) * falloff);
    } else {
      float shade = 0.96 - 0.22 * p.y + 0.07 * breath;
      gl_FragColor = vec4(colour * shade, falloff);
    }
  }
`;

const LIMBUS_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uInner;
  uniform float uOuter;
  uniform float uOpacity;
  varying vec2 vUv;

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    float ring = smoothstep(uInner - 0.06, uInner, r) * (1.0 - smoothstep(uOuter - 0.02, uOuter, r));
    if (ring <= 0.001) discard;
    gl_FragColor = vec4(uColor, ring * uOpacity);
  }
`;

const PUPIL_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uEdge;
  uniform float uRadius;
  uniform float uOpacity;
  varying vec2 vUv;

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p) / max(0.0001, uRadius);
    if (r > 1.0) discard;

    // 外缘极窄的过渡：贴住角膜缘领圈，不再有"玻璃珠"亮边
    float disc = 1.0 - smoothstep(0.965, 1.0, r);

    // 内陷：中心最深，靠近边缘略微抬起并带一点上缘阴影
    float depth = smoothstep(1.0, 0.15, r);          // 1=中心
    float topShadow = smoothstep(-0.2, 0.9, p.y);     // 上缘更暗 → 像凹进去
    vec3 col = mix(uEdge, uColor, depth);
    col *= 1.0 - 0.22 * topShadow * (1.0 - depth);

    gl_FragColor = vec4(col, disc * uOpacity);
  }
`;

const CATCH_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying vec2 vUv;

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    // 两处大小不同的反光和一弯柔光，随视线作小幅视差。
    vec2 q = mat2(0.83, -0.56, 0.56, 0.83) * p;
    float spot = length(q * vec2(0.78, 1.6));
    float pin = length(q - vec2(0.35, 0.035));
    float glow = 0.26 * pow(max(0.0, 1.0 - length(q)), 3.0);
    float spec = (1.0 - smoothstep(0.09, 0.18, spot))
               + 0.84 * (1.0 - smoothstep(0.036, 0.07, pin));
    float arc = abs(length(q - vec2(0.0, -1.04)) - 1.21);
    float rim = (1.0 - smoothstep(0.0, 0.065, arc)) * (1.0 - smoothstep(0.0, 0.81, abs(q.x)));
    gl_FragColor = vec4(uColor, (glow + spec + 0.32 * rim) * uOpacity);
  }
`;

/* ------------------------------------------------------------------ helpers */

function random(seed: { value: number }): number {
  seed.value = (seed.value * 1664525 + 1013904223) % 4294967296;
  return seed.value / 4294967296;
}

function buildGeometry(count: number): BufferGeometry {
  const seed = { value: 20261103 };
  const positions = new Float32Array(count * 3);
  const seeds = new Float32Array(count);
  const rings = new Float32Array(count);
  const sizes = new Float32Array(count);

  for (let i = 0; i < count; i += 1) {
    const roll = random(seed);
    let ring: number;
    let x = 0;
    let y = 0;
    let z = 0;
    let size = 0.006;

    if (roll < 0.72) {
      // 虹膜条纹：角度吸附到 320 条纤维，半径向内密集
      ring = 0;
      const radius = 0.265 + 0.695 * Math.pow(random(seed), 1.32);
      const fiber = Math.floor(random(seed) * 320);
      const angle = (fiber / 320) * Math.PI * 2 + (random(seed) - 0.5) * 0.018;
      x = Math.cos(angle) * radius;
      y = Math.sin(angle) * radius;
      z = (random(seed) - 0.5) * 0.04;
      size = 0.004 + random(seed) ** 3 * 0.008;
    } else if (roll < 0.86) {
      // 瞳孔环：一圈更密的粒子，压在瞳孔盘边缘
      ring = 1;
      const radius = 0.25 + random(seed) * 0.095;
      const angle = random(seed) * Math.PI * 2;
      x = Math.cos(angle) * radius;
      y = Math.sin(angle) * radius;
      z = (random(seed) - 0.5) * 0.01;
      size = 0.003 + random(seed) * 0.004;
    } else if (roll < 0.94) {
      // 外圈刻度
      ring = 3;
      const index = Math.floor(random(seed) * 216);
      const angle = (index / 216) * Math.PI * 2;
      const radius = 1.02 + (index % 3 === 0 ? 0.055 : 0.022);
      x = Math.cos(angle) * radius;
      y = Math.sin(angle) * radius;
      z = 0;
      size = 0.0055 + (index % 6 === 0 ? 0.0045 : 0);
    } else {
      // 空间尘埃
      ring = 2;
      const angle = random(seed) * Math.PI * 2;
      const radius = 1.2 + random(seed) * 0.9;
      x = Math.cos(angle) * radius;
      y = Math.sin(angle) * radius * 0.94;
      z = (random(seed) - 0.5) * 1.1;
      size = 0.003 + random(seed) * 0.0035;
    }

    positions[i * 3] = x;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = z;
    seeds[i] = random(seed);
    rings[i] = ring;
    sizes[i] = size;
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('aSeed', new Float32BufferAttribute(seeds, 1));
  geometry.setAttribute('aRing', new Float32BufferAttribute(rings, 1));
  geometry.setAttribute('aSize', new Float32BufferAttribute(sizes, 1));
  return geometry;
}

function cssColor(name: string, fallback: string): Color {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  try {
    return new Color(value || fallback);
  } catch {
    return new Color(fallback);
  }
}

interface Palette {
  core: Color;
  mid: Color;
  outer: Color;
  limbus: Color;
  pupil: Color;
  pupilEdge: Color;
  catch: Color;
  blend: typeof AdditiveBlending | typeof NormalBlending; // THREE.AdditiveBlending | THREE.NormalBlending
  heat: number;
  alpha: number;
}

function readPalette(theme: IrisTheme): Palette {
  if (theme === 'day') {
    return {
      core: cssColor('--iris-core', '#2b2117'),
      mid: cssColor('--iris-mid', '#6a4a1e'),
      outer: cssColor('--iris-outer', '#8a7f6a'),
      limbus: cssColor('--limbus', '#2b2117'),
      pupil: cssColor('--pupil', '#1a1410'),
      pupilEdge: cssColor('--pupil-edge', '#4a3a26'),
      catch: cssColor('--catch', '#fff8ec'),
      blend: NormalBlending,
      heat: 0.25,
      alpha: 0.57,
    };
  }

  return {
    core: cssColor('--iris-core', '#f2eadf'),
    mid: cssColor('--iris-mid', '#d9a441'),
    outer: cssColor('--iris-outer', '#9b8cf0'),
    limbus: cssColor('--limbus', '#05070c'),
    pupil: cssColor('--pupil', '#04050a'),
    pupilEdge: cssColor('--pupil-edge', '#3a2a12'),
    catch: cssColor('--catch', '#fff6e6'),
    blend: AdditiveBlending,
    heat: 0.55,
    alpha: 0.66,
  };
}

/* ------------------------------------------------------------------ renderer */

export function start(canvas: HTMLCanvasElement, tier: Tier, artwork: HTMLImageElement): IrisHandle {
  const cfg = TIER_CONFIG[tier];
  const P = IRIS_PARAMS;

  const renderer = new WebGLRenderer({
    canvas,
    antialias: tier === 'high',
    alpha: true,
    powerPreference: 'high-performance',
  });

  const dpr = Math.min(window.devicePixelRatio || 1, cfg.dprCap);
  renderer.setPixelRatio(dpr);
  renderer.setClearColor(0x000000, 0);

  const scene = new Scene();
  const camera = new OrthographicCamera(-1, 1, 1, -1, -10, 10);
  camera.position.z = 5;

  const geometry = buildGeometry(cfg.count);
  const points = new Points(geometry, new ShaderMaterial());
  const quad = new PlaneGeometry(2, 2);

  const readTheme = (): IrisTheme => document.documentElement.dataset.theme === 'light' ? 'day' : 'night';
  let theme = readTheme();
  let palette = readPalette(theme);

  const pointsUniforms = {
    uTime: { value: 0 },
    uPixelRatio: { value: dpr },
    uGalaxy: {value:0},
    uFlash: {value:2},
    uScale: { value: 500 },
    uDilate: { value: 0 },
    uProgress: { value: 0 },
    uPointerStrength: { value: 0 },
    uGaze: { value: new Float32Array([0, 0]) },
    uPointer: { value: new Float32Array([0, 0]) },
    uMaxGaze: { value: P.maxGaze },
    uPupilCenter: { value: new Float32Array([0, 0]) },
    uPupilRadius: { value: P.pupilRadius },
    uIrisHeat: { value: palette.heat },
    uSizeScale: { value: 1 },
    uHatch: { value: theme === 'day' ? 1 : 0 },
    uOpacity: { value: palette.alpha },
    uColorCore: { value: palette.core },
    uColorMid: { value: palette.mid },
    uColorOuter: { value: palette.outer },
  };

  points.material = new ShaderMaterial({
    uniforms: pointsUniforms,
    vertexShader: POINTS_VERTEX,
    fragmentShader: POINTS_FRAGMENT,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: palette.blend,
  });
  points.renderOrder = 2;

  const fibres = new Texture(artwork);
  fibres.needsUpdate = true;
  const irisUniforms = {
    uFibres: { value: fibres },
    uFlash: pointsUniforms.uFlash,
    uGalaxy: pointsUniforms.uGalaxy,
    uHatch: pointsUniforms.uHatch,
    uGaze: pointsUniforms.uGaze,
    uTime: pointsUniforms.uTime,
    uDilate: pointsUniforms.uDilate,
    uProgress: pointsUniforms.uProgress,
  };
  const haze = new Mesh(
    quad,
    new ShaderMaterial({
      uniforms: irisUniforms,
      vertexShader: MESH_VERTEX,
      fragmentShader: IRIS_FRAGMENT,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: palette.blend,
    })
  );

  haze.renderOrder = 1;

  const limbusUniforms = {
    uColor: { value: palette.limbus },
    uInner: { value: P.limbusInner },
    uOuter: { value: P.limbusOuter },
    uOpacity: { value: theme === 'day' ? 0.6 : 0.5 },
  };
  const limbus = new Mesh(
    quad,
    new ShaderMaterial({
      uniforms: limbusUniforms,
      vertexShader: MESH_VERTEX,
      fragmentShader: LIMBUS_FRAGMENT,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: NormalBlending,
    })
  );
  limbus.renderOrder = 3;

  const pupilUniforms = {
    uColor: { value: palette.pupil },
    uEdge: { value: palette.pupilEdge },
    uRadius: { value: 1.0 },
    uOpacity: { value: theme === 'day' ? 0.92 : 0.96 },
  };
  const pupil = new Mesh(
    quad,
    new ShaderMaterial({
      uniforms: pupilUniforms,
      vertexShader: MESH_VERTEX,
      fragmentShader: PUPIL_FRAGMENT,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: NormalBlending,
    })
  );
  pupil.renderOrder = 4;

  const catchUniforms = {
    uColor: { value: palette.catch },
    uOpacity: { value: theme === 'day' ? 0.35 : 0.85 },
  };
  const catchLight = new Mesh(
    quad,
    new ShaderMaterial({
      uniforms: catchUniforms,
      vertexShader: MESH_VERTEX,
      fragmentShader: CATCH_FRAGMENT,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: AdditiveBlending,
    })
  );
  catchLight.scale.setScalar(P.catchRadius);
  catchLight.renderOrder = 5;

  const orrery = createOrrery(tier === 'high');
  orrery.step(0, 0, 0, 2, 0, theme === 'day');
  scene.add(orrery.root, haze, points, limbus, pupil, catchLight);

  // 验收用：?layers=haze,points 只显示指定层，便于证明"没有第二个残留瞳孔"
  {
    const only = new URLSearchParams(location.search).get('layers');
    if (only) {
      orrery.root.visible = false;
      const keep = new Set(only.split(',').map((s) => s.trim()));
      const named: Record<string, Mesh | Points> = { haze, points, limbus, pupil, catch: catchLight };
      Object.entries(named).forEach(([name, obj]) => {
        obj.visible = keep.has(name);
      });
    }
  }

  // 只做"静态"变换：不引用 gaze/dilate（它们此刻还在 TDZ 中），
  // 保证 rAF 暂停时的首帧也不会把瞳孔画成 1.0 半径的黑盘。
  const syncAttachments = () => {
    pupil.scale.setScalar(P.pupilRadius);
    limbus.scale.setScalar(1);
    catchLight.scale.setScalar(P.catchRadius);
    pupil.position.copy(points.position);
    limbus.position.copy(points.position);
    catchLight.position.copy(points.position);
    catchLight.position.x += P.catchOffset.x;
    catchLight.position.y += P.catchOffset.y;
  };

  const layout = () => {
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    renderer.setSize(width, height, false);

    const aspect = width / Math.max(1, height);
    // 窄屏：让半径 1.05 的外圈刻度落在横向 92% 内，眼睛不会被裁切
    const halfHeight = Math.max(HALF_HEIGHT, 1.05 / (0.92 * aspect));
    const halfWidth = halfHeight * aspect;

    camera.left = -halfWidth;
    camera.right = halfWidth;
    camera.top = halfHeight;
    camera.bottom = -halfHeight;
    camera.updateProjectionMatrix();

    pointsUniforms.uScale.value = height / (2 * halfHeight);
    pointsUniforms.uPixelRatio.value = Math.min(window.devicePixelRatio || 1, cfg.dprCap);

    points.position.set(0, 0, 0);
    // 画幅和刻度现在共用中心原点。
    haze.position.copy(points.position);
    limbus.position.copy(points.position);
    pupil.position.copy(points.position);
    catchLight.position.copy(points.position);

    syncAttachments();
    renderer.render(scene, camera);
  };

  syncAttachments();
  layout();

  /* ---------------------------------------------------- 凝视状态机（P0） */
  const gaze = { x: 0, y: 0 };
  const target = { x: 0, y: 0 };
  let state: 'follow' | 'wander' | 'return' = 'wander';
  let pointerActive = false;
  let lastPointerMs = 0;
  let saccadeUntil = 0;
  let fixationUntil = 0;
  let wanderTarget = { x: 0, y: 0 };
  let saccadeFrom = { x: 0, y: 0 };
  let saccadeTo = { x: 0, y: 0 };
  let saccadeStart = 0;
  let saccadeDur = 0;
  let now = performance.now();

  const pointAt = (deg: number, radiusFrac: number) => ({
    x: Math.cos((deg * Math.PI) / 180) * radiusFrac * P.maxGaze,
    y: Math.sin((deg * Math.PI) / 180) * radiusFrac * P.maxGaze,
  });

  const pickWanderTarget = () => {
    // 避免连续两次看向同一侧：偏向当前注视的反方向
    const curDeg = (Math.atan2(gaze.y, gaze.x) * 180) / Math.PI;
    const opposite = curDeg + (Math.random() > 0.5 ? 120 : -120);
    const deg = opposite + (Math.random() - 0.5) * 110;
    const rf = P.wanderRadiusMin + Math.random() * (P.wanderRadiusMax - P.wanderRadiusMin);
    return pointAt(deg, rf);
  };

  const startSaccade = (to: { x: number; y: number }) => {
    const dx = to.x - gaze.x;
    const dy = to.y - gaze.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-4) return;

    // 角度幅度 → 眼跳时长（D = 20 + 2A ms，A 取注视锥角）
    const ampDeg = (Math.atan2(dist, P.maxGaze) * 180) / Math.PI;
    const durMs = Math.min(P.saccadeMaxMs, Math.max(P.saccadeFloorMs, 20 + 2 * ampDeg));

    saccadeFrom = { x: gaze.x, y: gaze.y };
    saccadeTo = { x: to.x, y: to.y };
    saccadeStart = now;
    saccadeDur = durMs;
    saccadeUntil = now + durMs;
  };

  const enterWander = () => {
    state = 'wander';
    fixationUntil = now + (Math.random() < P.fixLongChance
      ? P.fixLongMs
      : P.fixMinMs + Math.random() * (P.fixMaxMs - P.fixMinMs));
    wanderTarget = pickWanderTarget();
    // 关键：把注视目标也切到漫游点，否则阻尼会把视线又拉回旧的指针位置
    target.x = wanderTarget.x;
    target.y = wanderTarget.y;
    startSaccade(wanderTarget);
  };

  const onPointerMove = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return;
    pointerActive = true;
    saccadeUntil = 0;
    lastPointerMs = performance.now();
    state = 'follow';
    updatePointer(event.clientX, event.clientY);
  };

  const onPointerLeave = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return;
    pointerActive = false;
    state = 'return';
    pointerTargetStrength = 0;
    dilateTarget = 0;
  };

  const trigger = () => { irisUniforms.uFlash.value = 0; };
  const hero = canvas.closest<HTMLElement>('[data-hero]') ?? document.body;
  const isolate = new URLSearchParams(location.search).has('layers');
  const cosmos = hero.querySelector<HTMLButtonElement>('.cosmos')!;
  let galaxyTarget = 0;
  cosmos.hidden = false;
  cosmos.onclick = () => {
    galaxyTarget = 1 - galaxyTarget;
    cosmos.ariaPressed = String(Boolean(galaxyTarget));
    cosmos.querySelector('span')!.textContent = galaxyTarget ? '回到虹膜' : '展开星系';
    hero.classList.toggle('starfield',Boolean(galaxyTarget));
    trigger();
  };
  const flash = (e: Event) => {
    if (e.target instanceof Element && e.target.closest('.viewport') && !e.target.closest('a,button')) trigger();
  };
  hero?.addEventListener('click', flash);
  hero?.addEventListener('iris-pulse', trigger);
  let touchReset: number | undefined;
  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType !== 'touch') return;
    if (
      !(event.target instanceof Element) ||
      !event.target.closest('[data-hero]') ||
      event.target.closest('a, button')
    ) return;
    updatePointer(event.clientX, event.clientY);
    lastPointerMs = performance.now();
    state = 'follow';
    saccadeUntil = 0;
    dilateTarget = 1;
    window.clearTimeout(touchReset);
    touchReset = window.setTimeout(() => {
      dilateTarget = 0;
    }, 420);
    pointerTargetStrength = 0;
  };

  /* ------------------------------------------------ 坐标链（P0 核心修复） */
  let pointerWorld = { x: 0, y: 0 }; // 对象空间（= 世界 − points.position）
  let pointerCss = { x: 0, y: 0 };
  let pointerStrength = 0;
  let pointerTargetStrength = 0;
  let dilate = 0;
  let dilateTarget = 0;

  const updatePointer = (clientX: number, clientY: number) => {
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    pointerCss = { x: clientX, y: clientY };

    // 视口坐标 → canvas 局部 NDC（clientX/Y 与 rect 都是视口坐标，不再叠加 scrollY）
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((clientY - rect.top) / rect.height) * 2 - 1);

    const halfW = (camera.right - camera.left) / 2;
    const halfH = (camera.top - camera.bottom) / 2;

    // 世界坐标 → 对象坐标（关键：减去 points.position）
    const wx = nx * halfW;
    const wy = ny * halfH;
    pointerWorld = { x: wx - points.position.x, y: wy - points.position.y };

    // 注视目标：方向 = 指针方向（对象空间），幅度按距离，上限 maxGaze
    const dist = Math.hypot(pointerWorld.x, pointerWorld.y);
    const clamped = Math.min(1, dist / 1.15);
    const angle = Math.atan2(pointerWorld.y, pointerWorld.x);
    const size = P.maxGaze * clamped;
    target.x = Math.cos(angle) * size;
    target.y = Math.sin(angle) * size;

    pointerTargetStrength = dist < P.repelRadius ? 1 - dist / P.repelRadius : 0;
    dilateTarget = dist < 0.9 ? (0.9 - dist) / 0.9 : 0;
  };

  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerleave', onPointerLeave, { passive: true });
  window.addEventListener('pointerdown', onPointerDown, { passive: true });

  /* ------------------------------------------------------------ 滚动 */

  let dissolve = 0;

  /* ------------------------------------------------------ 暂停 / 生命周期 */
  let visible = document.visibilityState === 'visible';
  let inView = true;
  let rafId = 0;
  let disposed = false;
  let contextLost = false;
  let animated = hero.classList.contains('moving');
  const shouldRun = () => animated && visible && inView && !disposed && !contextLost;

  const onVisibility = () => {
    visible = document.visibilityState === 'visible';
    if (shouldRun()) schedule();
    else cancel();
  };

  const onMotion = () => {
    animated = hero.classList.contains('moving');
    if (!animated) {
      cancel();
      canvas.dataset.ready = 'false';
    } else if (!contextLost) {
      canvas.dataset.ready = String(animated);
      schedule();
    }
  };
  hero.addEventListener('iris-motion', onMotion);

  const io = new IntersectionObserver(
    (entries) => {
      inView = entries.some((entry) => entry.isIntersecting);
      if (shouldRun()) schedule();
      else cancel();
    },
    { rootMargin: '200px' }
  );
  io.observe(hero);

  /* ---------------------------------------------------------- 主循环 */
  let eyeCenterX = 0;
  let eyeCenterY = 0;
  let lastTime = performance.now();
  let elapsed = 0;

  const damp = (current: number, goal: number, lambda: number, dt: number) =>
    current + (goal - current) * (1 - Math.exp(-lambda * dt));

  const frame = (time: number) => {
    rafId = 0;
    if (!shouldRun()) return;

    const dt = Math.min(0.05, Math.max(0, (time - lastTime) / 1000));
    lastTime = time;
    elapsed += dt;
    irisUniforms.uFlash.value = Math.min(2, irisUniforms.uFlash.value + dt);
    now = performance.now();

    // --- 状态推进 ---
    if (state === 'follow' && now - lastPointerMs > P.idleMs) {
      // 指针停了：从当前注视点起，开始自主游走
      enterWander();
    } else if (state === 'wander' && now > fixationUntil) {
      enterWander();
    } else if (state === 'return') {
      target.x = 0;
      target.y = 0;
      if (Math.hypot(gaze.x, gaze.y) < 0.01) enterWander();
    }

    // --- 眼跳：按计划曲线推进（不是纯阻尼，保证"快速到位"）---
    if (now < saccadeUntil) {
      const t = Math.min(1, (now - saccadeStart) / saccadeDur);
      // easeOutCubic：起步快、末端自然减速
      const e = 1 - Math.pow(1 - t, 3);
      gaze.x = saccadeFrom.x + (saccadeTo.x - saccadeFrom.x) * e;
      gaze.y = saccadeFrom.y + (saccadeTo.y - saccadeFrom.y) * e;
    } else {
      const lambda =
        state === 'return' ? P.lambdaReturn : now - lastPointerMs < 120 ? P.lambdaSaccade : P.lambdaFollow;
      gaze.x = damp(gaze.x, target.x, lambda, dt);
      gaze.y = damp(gaze.y, target.y, lambda, dt);
    }

    // 幅度上限（对象空间，圆形而非方形）
    const mag = Math.hypot(gaze.x, gaze.y);
    if (mag > P.maxGaze) {
      gaze.x = (gaze.x / mag) * P.maxGaze;
      gaze.y = (gaze.y / mag) * P.maxGaze;
    }

    // 微漂移（固定频率，不是每帧随机）
    const drift = (P.microDriftDeg * Math.PI) / 180;
    const dx = Math.sin(elapsed * 0.37) * drift * P.maxGaze;
    const dy = Math.cos(elapsed * 0.29 + 1.7) * drift * P.maxGaze;

    pointerStrength = damp(pointerStrength, pointerTargetStrength, 6, dt);
    // 静息时细微的瞳孔律动，同时驱动组织、粒子和瞳孔盘。
    const resting = 0.085 + 0.06 * Math.sin(elapsed * 1.31) + 0.025 * Math.sin(elapsed * 2.74);
    dilate = damp(dilate, Math.max(resting, dilateTarget), 4, dt);
    dissolve = damp(dissolve, Number(hero.dataset.travel || 0), 10, dt);
    const galaxy = damp(pointsUniforms.uGalaxy.value,galaxyTarget,3.8,dt);
    pointsUniforms.uGalaxy.value = galaxy < .001 ? 0 : galaxy;
    orrery.step(elapsed,gaze.x,gaze.y,irisUniforms.uFlash.value,dissolve,theme === 'day');
    orrery.root.scale.setScalar(1 + 2.6*galaxy*galaxy);
    orrery.root.visible = galaxy < .985 && !isolate;

    pointsUniforms.uTime.value = elapsed;
    pointsUniforms.uGaze.value[0] = gaze.x;
    pointsUniforms.uGaze.value[1] = gaze.y;
    pointsUniforms.uPointer.value[0] = pointerWorld.x;
    pointsUniforms.uPointer.value[1] = pointerWorld.y;
    pointsUniforms.uPointerStrength.value = pointerStrength;
    pointsUniforms.uProgress.value = Math.max(0, (dissolve - .5) * 1.5);
    pointsUniforms.uDilate.value = dilate;
    pointsUniforms.uPupilRadius.value = P.pupilRadius * (1 + dilate * 0.12);

    // 统一眼睛坐标系：极点在球面旋转后的正交投影 = 瞳孔中心
    const cosG = Math.sqrt(Math.max(0, 1 - gaze.x * gaze.x - gaze.y * gaze.y));
    const eyeX = gaze.x + dx * 0.35;
    const eyeY = cosG * gaze.y + dy * 0.35;

    pointsUniforms.uPupilCenter.value[0] = eyeX;
    pointsUniforms.uPupilCenter.value[1] = eyeY;
    eyeCenterX = eyeX;
    eyeCenterY = eyeY;

    pupil.position.set(points.position.x + eyeX, points.position.y + eyeY, 0);
    pupil.scale.setScalar(pointsUniforms.uPupilRadius.value);

    // 角膜缘是"轮廓"，球面旋转时几乎不动
    limbus.position.set(
      points.position.x + eyeX * 0.12,
      points.position.y + eyeY * 0.12,
      0
    );
    limbus.scale.setScalar(1);

    // 与虹膜一道淡出，让粒子单独散开。
    const fade = (1-galaxy) * (1 - Math.min(1, Math.max(0, (dissolve - .52) / .29)));
    pupilUniforms.uOpacity.value = fade;
    catchUniforms.uOpacity.value = fade * (theme === 'day' ? 0.79 : 0.93);
    limbusUniforms.uOpacity.value = fade * (theme === 'day' ? 0 : 0.34);

    // 高光的位移略小于瞳孔，维持角膜视差。
    catchLight.position.set(
      points.position.x + eyeX * 0.82 + P.catchOffset.x,
      points.position.y + eyeY * 0.82 + P.catchOffset.y,
      0
    );
    catchLight.scale.setScalar(P.catchRadius * (1 + dilate * 0.1));

    renderer.render(scene, camera);
    rafId = window.requestAnimationFrame(frame);
  };

  function schedule() {
    if (rafId || !shouldRun()) return;
    lastTime = performance.now();
    rafId = window.requestAnimationFrame(frame);
  }

  function cancel() {
    if (!rafId) return;
    window.cancelAnimationFrame(rafId);
    rafId = 0;
  }

  document.addEventListener('visibilitychange', onVisibility);

  const resizeObserver = new ResizeObserver(() => layout());
  resizeObserver.observe(canvas);

  const onContextLost = (event: Event) => {
    event.preventDefault();
    contextLost = true;
    cancel();
    canvas.dataset.ready = 'false';
  };
  const onContextRestored = () => {
    contextLost = false;
    renderer.render(scene, camera);
    canvas.dataset.ready = String(animated);
    schedule();
  };
  canvas.addEventListener('webglcontextlost', onContextLost);
  canvas.addEventListener('webglcontextrestored', onContextRestored);

  /* --------------------------------------------------------- 主题切换 */
  const applyTheme = (next: IrisTheme) => {
    theme = next;
    palette = readPalette(theme);

    pointsUniforms.uColorCore.value = palette.core;
    pointsUniforms.uColorMid.value = palette.mid;
    pointsUniforms.uColorOuter.value = palette.outer;
    pointsUniforms.uIrisHeat.value = palette.heat;
    pointsUniforms.uSizeScale.value = 1;
    pointsUniforms.uHatch.value = theme === 'day' ? 1 : 0;
    pointsUniforms.uOpacity.value = palette.alpha;

    limbusUniforms.uColor.value = palette.limbus;
    limbusUniforms.uOpacity.value = theme === 'day' ? 0 : 0.34;

    pupilUniforms.uColor.value = palette.pupil;
    pupilUniforms.uEdge.value = palette.pupilEdge;
    pupilUniforms.uOpacity.value = theme === 'day' ? 0.9 : 0.96;

    catchUniforms.uColor.value = palette.catch;
    catchUniforms.uOpacity.value = theme === 'day' ? 0.79 : 0.93;

    // blending 是渲染状态，不是 uniform：必须改材质并重新编译
    const mats = [points.material, haze.material] as ShaderMaterial[];
    mats.forEach((m) => {
      if (m.blending !== palette.blend) {
        m.blending = palette.blend;
        m.needsUpdate = true;
      }
    });

    renderer.render(scene, camera);
  };

  applyTheme(theme);

  const themeObserver = new MutationObserver(() => {
    const next = readTheme();
    if (next !== theme) applyTheme(next);
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  renderer.render(scene, camera);
  canvas.dataset.ready = String(animated);
  fixationUntil = performance.now() + 1800;
  schedule();

  /* ------------------------------------------------------------- 调试 */
  const debugEnabled = new URLSearchParams(location.search).get('debug') === 'iris';
  let debugCleanup: (() => void) | null = null;

  if (debugEnabled) {
    import('./debug')
      .then((mod) => {
        debugCleanup = mod.mountDebugMarkers({
          canvas,
          camera,
          points,
          getPointerCss: () => pointerCss,
          getPointerObject: () => pointerWorld,
          getGaze: () => gaze,
          getMaxGaze: () => P.maxGaze,
          getEyeCenter: () => ({ x: eyeCenterX, y: eyeCenterY }),
          isPointerActive: () => pointerActive,
        });
      })
      .catch(() => {});
  }

  // 坐标链探针：随时按需计算三条位置（不改 DOM，避免自动化观察被打断）
  (window as unknown as Record<string, unknown>).__irisProbe = () => {
    const rect = canvas.getBoundingClientRect();
    const halfW = (camera.right - camera.left) / 2;
    const halfH = (camera.top - camera.bottom) / 2;
    const toScreen = (wx: number, wy: number) => ({
      x: rect.left + (wx / halfW * 0.5 + 0.5) * rect.width,
      y: rect.top + (0.5 - (wy / halfH) * 0.5) * rect.height,
    });
    const raw = toScreen(pointerWorld.x, pointerWorld.y);
    const center = toScreen(pointerWorld.x + points.position.x, pointerWorld.y + points.position.y);
    return {
      css: pointerCss,
      shaderRaw: raw,
      center,
      deltaCssCenter: Math.hypot(center.x - pointerCss.x, center.y - pointerCss.y),
      deltaCssRaw: Math.hypot(raw.x - pointerCss.x, raw.y - pointerCss.y),
      objectOffsetY: points.position.y,
      eyeCenter: { x: eyeCenterX, y: eyeCenterY },
      instrumentCenter: { x: points.position.x, y: points.position.y },
      pupilInsideIris: Math.hypot(eyeCenterX, eyeCenterY) + P.pupilRadius <= 0.95,
      rect: { w: rect.width, h: rect.height },
      dpr: renderer.getPixelRatio(),
      scrollY: window.scrollY,
    };
  };
  // 供自动化验收读取（不参与渲染）
  (window as unknown as Record<string, unknown>).__iris = {
    getState: () => ({
      state,
      gazeDeg: (Math.atan2(gaze.y, gaze.x) * 180) / Math.PI,
      gazeMag: Math.hypot(gaze.x, gaze.y) / P.maxGaze,
      targetDeg: (Math.atan2(target.y, target.x) * 180) / Math.PI,
      pointerActive,
      theme,
      pointerCss,
      pointerObject: pointerWorld,
      saccadeActive: performance.now() < saccadeUntil,
      msSincePointer: performance.now() - lastPointerMs,
      dpr: renderer.getPixelRatio(),
      drawCalls: renderer.info.render.calls,
      count: cfg.count,
    }),
  };

  /* ------------------------------------------------------------- 释放 */
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    cancel();
    hero.removeEventListener('iris-motion', onMotion);
    io.disconnect();
    resizeObserver.disconnect();
    themeObserver.disconnect();
    window.clearTimeout(touchReset);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerleave', onPointerLeave);
    cosmos.onclick = null;
    hero?.removeEventListener('click', flash);
    hero?.removeEventListener('iris-pulse', trigger);
    window.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('webglcontextlost', onContextLost);
    canvas.removeEventListener('webglcontextrestored', onContextRestored);
    debugCleanup?.();

    orrery.dispose();
    geometry.dispose();
    quad.dispose();
    fibres.dispose();
    [points, haze, limbus, pupil, catchLight].forEach((obj) => {
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      materials.forEach(material => material.dispose());
    });
    renderer.dispose();
    renderer.forceContextLoss();
    delete (window as unknown as Record<string, unknown>).__iris;
  };

  window.addEventListener('pagehide', (event) => {
    if (!event.persisted) dispose();
  });

  return { dispose, setTheme: applyTheme };
}
