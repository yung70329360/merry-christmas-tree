// Particle Christmas tree — Three.js
// 劇情：光球飛入 → 三顆光球螺旋上升、樹從軌跡長出 → 金色光幕由上往下點亮每一層
//      → 一顆光球繞樹畫出緞帶 → 樹頂星星點亮 + 光環爆開 → 極光、雪、煙火、手寫祝福
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { HandSensor } from './gestures.js';
import * as Photos from './photos.js';

// ───────────────────────── config ─────────────────────────
const params = new URLSearchParams(location.search);
const TREE = { H: 10, R: 4.4, tiers: 30 };
// 公開版（<html data-public>）：照片、拍立得文字、祝福語都固定讀網站裡的 photos/manifest.json，
// 不讀也不寫訪客瀏覽器裡的資料，也沒有上傳、編輯的按鈕
const PUBLIC = document.documentElement.hasAttribute('data-public');
// 文字設定：本機已存的 > 網址參數 > 預設
const savedSettings = PUBLIC ? {} : (() => { try { return JSON.parse(localStorage.getItem('xmas-settings') || '{}'); } catch { return {}; } })();
const SETTINGS = {
  msg: savedSettings.msg ?? params.get('msg') ?? 'Merry Christmas',
  to: (savedSettings.to === 'To My Love' ? '' : savedSettings.to) ?? params.get('to') ?? '',
  caption: savedSettings.caption ?? params.get('caption') ?? 'Merry Christmas ♥',
};
const isMobile = matchMedia('(pointer:coarse)').matches || Math.min(innerWidth, innerHeight) < 600;
const Q = isMobile ? 0.45 : 1;
const PALETTE = { needle: '#6a99de', light: '#ffc98a', aurora: '#2fe0a6' };

// timeline (seconds)
const TL = {
  orbIn: 0.5, spiral: 2.4, spiralDur: 2.3,
  veil: 4.7, veilDur: 2.45,
  solo: 7.3, soloDur: 3.0,
  star: 10.35, aurora: 10.6, fireworks: 12.0,
  text1: 12.4, text1Dur: 2.6, text2: 15.0, text2Dur: 2.2,
};

const TAU = Math.PI * 2;
const rand = (a = 0, b = 1) => a + Math.random() * (b - a);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const easeInOutCubic = x => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const easeOutCubic = x => 1 - Math.pow(1 - x, 3);
const col = hex => new THREE.Color(hex);

// ───────────────────────── renderer ─────────────────────────
const canvas = document.getElementById('c');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
} catch (e) {
  document.getElementById('err').style.display = 'grid';
  throw e;
}
// 解析度：用螢幕原生解析度（最多 2 倍），清楚又不浪費；真的太慢時才往下調
const DPR = Math.min(devicePixelRatio, isMobile ? 1.5 : 2);
const DPR_MAX = DPR;
let curDpr = DPR;
renderer.setPixelRatio(curDpr);
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.setClearColor(0x02040a);

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x0d1a2e, 0.0125);

const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.1, 1500);
const CAM_TARGET = new THREE.Vector3(0, 4.9, 0);

// 不用 MSAA：在內建顯示卡上成本是原本的 4 倍；原生解析度下邊緣已經夠平滑
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.65, 0.45, 0.32);
composer.addPass(bloom);
// 光暈遮罩：畫面的 alpha 當作「可以發光的程度」。一般物件 alpha = 1；
// 拍立得下方寫字那一塊寫入較低的 alpha，只有那裡的光暈變弱，白框其他地方照常發光。
bloom.materialHighPassFilter.fragmentShader = bloom.materialHighPassFilter.fragmentShader.replace(
  'gl_FragColor = mix( outputColor, texel, alpha );',
  'gl_FragColor = mix( outputColor, texel, alpha ); gl_FragColor.rgb *= clamp( texel.a, 0.0, 1.0 );');
bloom.materialHighPassFilter.needsUpdate = true;
composer.addPass(new OutputPass());

const controls = new OrbitControls(camera, canvas);
controls.target.copy(CAM_TARGET);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.enablePan = false;
controls.minDistance = 9;
controls.maxDistance = 60;
controls.maxPolarAngle = Math.PI * 0.53;
controls.rotateSpeed = 0.5;
let userMoved = false;
controls.addEventListener('start', () => { userMoved = true; });

// shared uniforms
const U = {
  uTime: { value: 0 },
  uScale: { value: 1 }, // pixels per world unit at distance 1
  uMorph: { value: 0 }, // 0 = tree (closed), 1 = scattered (open)
};

function fitCamera() {
  const aspect = innerWidth / innerHeight;
  const halfV = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const needH = (12.6 / 2) / halfV;
  const needW = (TREE.R * 2 + 3.2) / 2 / (halfV * aspect);
  return Math.max(needH, needW) * 1.14;
}
let baseDist = fitCamera();

function onResize() {
  renderer.setPixelRatio(curDpr);
  composer.setPixelRatio(curDpr);
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
  bloom.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  const h = renderer.getDrawingBufferSize(new THREE.Vector2()).y;
  U.uScale.value = h / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
  baseDist = fitCamera();
}
addEventListener('resize', onResize);
onResize();

// ───────────────────────── sky ─────────────────────────
const skyMat = new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: { uAurora: { value: 0 } },
  vertexShader: /* glsl */`
    varying vec3 vDir;
    void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: /* glsl */`
    uniform float uAurora; varying vec3 vDir;
    void main(){
      float h = vDir.y;
      vec3 top = vec3(0.006,0.011,0.028);
      vec3 hor = vec3(0.040,0.068,0.118);
      vec3 c = mix(hor, top, smoothstep(-0.02, 0.55, h));
      c += vec3(0.002,0.03,0.018) * uAurora * exp(-pow((h-0.12)/0.08, 2.0));
      gl_FragColor = vec4(c, 1.0);
    }`,
});
const sky = new THREE.Mesh(new THREE.SphereGeometry(600, 32, 16), skyMat);
sky.renderOrder = -10;
scene.add(sky);

// stars
{
  const n = 1800;
  const pos = new Float32Array(n * 3), rnd = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const th = rand(0, TAU), y = Math.pow(Math.random(), 0.8) * 0.95 + 0.04;
    const r = Math.sqrt(1 - y * y);
    pos.set([Math.cos(th) * r * 520, y * 520, Math.sin(th) * r * 520], i * 3);
    rnd[i] = Math.random();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aR', new THREE.BufferAttribute(rnd, 1));
  const m = new THREE.ShaderMaterial({
    uniforms: { uTime: U.uTime, uDpr: { value: DPR } }, transparent: true, depthWrite: false, fog: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */`
      uniform float uTime, uDpr; attribute float aR; varying float vA;
      void main(){
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0);
        vA = (0.25 + 0.75*aR*aR) * (0.6 + 0.4*sin(uTime*(0.8+aR*2.0) + aR*50.0)) * smoothstep(0.0, 120.0, position.y);
        gl_PointSize = (0.8 + aR*1.8) * uDpr;
      }`,
    fragmentShader: /* glsl */`
      varying float vA;
      void main(){ float d = length(gl_PointCoord-0.5); float a = 1.0 - smoothstep(0.0,0.5,d); gl_FragColor = vec4(vec3(0.8,0.87,1.0), a*vA*0.8); }`,
  });
  const stars = new THREE.Points(g, m);
  stars.renderOrder = -9;
  stars.frustumCulled = false;
  scene.add(stars);
}

// aurora curtain
const auroraMat = new THREE.ShaderMaterial({
  uniforms: { uTime: U.uTime, uAmt: { value: 0 }, uCol: { value: col(PALETTE.aurora) } },
  transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  vertexShader: /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: /* glsl */`
    uniform float uTime, uAmt; uniform vec3 uCol; varying vec2 vUv;
    float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
    float noise(vec2 p){ vec2 i=floor(p), f=fract(p); vec2 u=f*f*(3.0-2.0*f);
      return mix(mix(hash(i),hash(i+vec2(1,0)),u.x), mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),u.x), u.y); }
    float fbm(vec2 p){ float v=0.0, a=0.5; for(int i=0;i<5;i++){ v+=a*noise(p); p*=2.03; a*=0.5; } return v; }
    // 影片一的極光：翠綠光幕緊貼樹梢，底邊一條細亮的裙襬，
    // 上方是長短不一、細密的直向光絲（多種粗細疊加），光絲會左右流動、亮度沿光幕傳遞
    float n1(float x){ float i = floor(x), f = fract(x); float u = f*f*(3.0-2.0*f);
      return mix(hash(vec2(i, 17.0)), hash(vec2(i + 1.0, 17.0)), u); }
    vec3 aurCol(float h){
      vec3 c = mix(vec3(0.5, 1.0, 0.38), vec3(0.08, 1.0, 0.36), smoothstep(0.0, 0.02, h));
      return mix(c, vec3(0.03, 0.62, 0.42), smoothstep(0.03, 0.16, h));
    }
    float curtain(vec2 uv, float seed, float base0, float t, out float hOut){
      float X = uv.x * 40.0;
      float fold = fbm(vec2(X*0.16 + t*0.025 + seed, seed*1.7));
      float xs = X + 3.5*(fold - 0.5) + 0.5*sin(X*0.33 + t*0.1 + seed);
      float base = base0 + 0.035*(fbm(vec2(X*0.08 - t*0.018 + seed, 5.3 + seed)) - 0.5) + 0.01*sin(X*0.45 + t*0.18 + seed);
      float d = uv.y - base;
      float h = max(d, 0.0);
      // 細密光絲：三種粗細疊加，各自往不同方向慢慢流動
      float r = 0.5*n1(xs*6.0 + t*0.15 + seed*13.0) + 0.3*n1(xs*17.0 - t*0.3 + seed*7.0) + 0.2*n1(xs*47.0 + t*0.55);
      r = smoothstep(0.22, 0.85, r);
      // 每條光絲高度不同
      float len = mix(0.03, 0.15, n1(xs*4.0 + seed*3.0 + t*0.05));
      float body = smoothstep(-0.012, 0.006, d) * exp(-h / len);
      float hem = exp(-abs(d)*150.0) * 0.55;              // 底邊細亮的裙襬
      float pulse = 0.55 + 0.45*sin(X*0.25 - t*0.55 + seed*2.0 + 2.0*fold); // 亮度沿光幕流動
      hOut = h;
      return (body*(0.3 + 0.7*r) + hem*(0.5 + 0.5*r)) * (0.6 + 0.4*pulse);
    }
    void main(){
      vec2 uv = vUv;
      float t = uTime;
      float h1, h2;
      float a1 = curtain(uv, 0.0, 0.42, t, h1);
      float a2 = curtain(uv, 4.3, 0.475, t*0.8, h2) * 0.4;   // 後面一層較淡、較高，增加層次
      vec3 c = (aurCol(h1)*a1 + aurCol(h2)*a2) / max(a1 + a2, 1e-3);
      float a = a1 + a2;
      // 光幕上方淡淡的青綠霧光
      float haze = smoothstep(0.41, 0.46, uv.y) * exp(-max(uv.y - 0.44, 0.0) / 0.12) * 0.12;
      c = mix(c, vec3(0.04, 0.6, 0.4), haze / max(a + haze, 1e-3));
      a += haze;
      // 大範圍的明暗：有的地方亮、有的地方淡
      a *= 0.35 + 0.65*smoothstep(0.2, 0.7, fbm(vec2(uv.x*40.0*0.07 + t*0.015, 9.1)));
      a *= smoothstep(0.0, 0.03, uv.x) * (1.0 - smoothstep(0.97, 1.0, uv.x));
      a *= 1.0 - smoothstep(0.75, 0.92, uv.y);
      gl_FragColor = vec4(c, a * uAmt * 0.32);
    }`,
});
{
  const g = new THREE.CylinderGeometry(260, 260, 150, 256, 1, true, 0, Math.PI * 2);
  const aurora = new THREE.Mesh(g, auroraMat);
  aurora.position.y = 45;
  aurora.renderOrder = -8;
  scene.add(aurora);
}

// ───────────────────────── ground & forest ─────────────────────────
function groundH(x, z) {
  const d = Math.hypot(x, z);
  const far = smooth(70, 210, d);
  const n = Math.sin(x * 0.031 + 1.3) * 0.5 + Math.sin(z * 0.045 + x * 0.018) * 0.35 + Math.sin(x * 0.012 - z * 0.017) * 0.85;
  const near = Math.sin(x * 0.15) * Math.cos(z * 0.13) * 0.12 * smooth(18, 30, d);
  return near * (1 - far) + far * (5 + n * 7);
}
{
  const g = new THREE.PlaneGeometry(900, 900, 240, 240);
  g.rotateX(-Math.PI / 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setY(i, groundH(p.getX(i), p.getZ(i)));
  g.computeVertexNormals();
  const ground = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: 0x22355a }));
  scene.add(ground);
}
scene.add(new THREE.HemisphereLight(0x5a78b0, 0x0a0e18, 0.75));
const moon = new THREE.DirectionalLight(0x9db5e6, 0.5);
moon.position.set(-40, 60, -30);
scene.add(moon);
const treeLight = new THREE.PointLight(0x9fc2ff, 0, 45, 1.1);
treeLight.position.set(0, 2.5, 0);
scene.add(treeLight);

// pine silhouettes
{
  const parts = [];
  for (let i = 0; i < 5; i++) {
    const c = new THREE.ConeGeometry(1.05 * (1 - i * 0.16), 1.5, 7, 1, true);
    c.translate(0, 1.0 + i * 0.72, 0);
    parts.push(c);
  }
  const trunk = new THREE.CylinderGeometry(0.1, 0.14, 0.8, 5);
  trunk.translate(0, 0.4, 0);
  parts.push(trunk);
  const pine = mergeGeometries(parts.map(p => p.toNonIndexed()));
  const mat = new THREE.MeshLambertMaterial({ color: 0x0a1322, side: THREE.DoubleSide });
  const N = Math.round(520 * (isMobile ? 0.6 : 1));
  const inst = new THREE.InstancedMesh(pine, mat, N);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), v = new THREE.Vector3();
  let k = 0, guard = 0;
  while (k < N && guard++ < 20000) {
    const r = 55 + Math.pow(Math.random(), 0.8) * 190;
    const a = rand(0, TAU);
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (z > -10 && r < 80) continue; // keep the foreground clear
    const sc = rand(1.0, 2.5) * (0.7 + r / 170);
    v.set(x, groundH(x, z) - 0.3, z);
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rand(0, TAU));
    s.set(sc * rand(0.8, 1.1), sc * rand(0.9, 1.5), sc * rand(0.8, 1.1));
    m.compose(v, q, s);
    inst.setMatrixAt(k++, m);
  }
  inst.count = k;
  scene.add(inst);
}

// glow on the snow under the tree
const glowMat = new THREE.ShaderMaterial({
  uniforms: { uAmt: { value: 0 }, uAur: { value: 0 } },
  transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, fog: false,
  vertexShader: /* glsl */`varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: /* glsl */`
    uniform float uAmt, uAur; varying vec2 vUv;
    void main(){
      float d = length(vUv-0.5)*2.0;
      float a = exp(-d*d*3.2) * uAmt;
      vec3 c = mix(vec3(0.30,0.45,0.85), vec3(0.18,0.78,0.55), uAur);
      gl_FragColor = vec4(c, a*0.22);
    }`,
});
{
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(20, 20), glowMat);
  glow.rotation.x = -Math.PI / 2;
  glow.position.y = 0.05;
  glow.renderOrder = 0;
  scene.add(glow);
}

// snow
const snowMat = new THREE.ShaderMaterial({
  uniforms: { uTime: U.uTime, uScale: U.uScale, uAmt: { value: 0.25 } },
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  vertexShader: /* glsl */`
    uniform float uTime, uScale, uAmt; attribute vec4 aR; varying float vA;
    void main(){
      vec3 p = position;
      float span = 34.0;
      p.y = mod(p.y - uTime*(0.6 + aR.x*0.8), span) - 2.0;
      p.x += sin(uTime*(0.3+aR.y*0.5) + aR.z*30.0) * 0.8;
      p.z += cos(uTime*(0.25+aR.x*0.4) + aR.y*30.0) * 0.6;
      vec4 mv = modelViewMatrix * vec4(p,1.0);
      gl_Position = projectionMatrix * mv;
      float on = step(aR.w, uAmt);
      vA = on * smoothstep(1.5, 6.0, -mv.z) * (1.0 - smoothstep(40.0, 80.0, -mv.z));
      float ps = min((0.05 + aR.x*0.07) * uScale / max(-mv.z, 0.5), 40.0);
      if(ps < 1.0){ vA *= ps; ps = 1.0; }
      gl_PointSize = ps;
    }`,
  fragmentShader: /* glsl */`
    varying float vA;
    void main(){ float d = length(gl_PointCoord-0.5)*2.0; if(d > 1.0) discard; float a = pow(1.0 - d, 1.6); gl_FragColor = vec4(vec3(0.85,0.9,1.0), clamp(a*vA*0.85, 0.0, 1.0)); }`,
});
{
  const n = Math.round(6000 * Q);
  const pos = new Float32Array(n * 3), r = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    pos.set([rand(-45, 45), rand(0, 34), rand(-55, 28)], i * 3);
    r.set([Math.random(), Math.random(), Math.random(), Math.random()], i * 4);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aR', new THREE.BufferAttribute(r, 4));
  const snow = new THREE.Points(g, snowMat);
  snow.frustumCulled = false;
  snow.renderOrder = 5;
  scene.add(snow);
}

// ───────────────────────── tree group ─────────────────────────
// spinGroup is turned by the hand / gestures; treeGroup spins slowly on its own inside it
const spinGroup = new THREE.Group();
scene.add(spinGroup);
const treeGroup = new THREE.Group();
spinGroup.add(treeGroup);

const { H, R, tiers: NT } = TREE;

// three orbs spiral up around the tree
function orbPath(k, u, out = new THREE.Vector3()) {
  const r = R * (1 - u) + 1.5 * Math.pow(Math.max(1 - u, 0), 0.8);
  const a = k * TAU / 3 + u * TAU * 2.25;
  return out.set(r * Math.cos(a), u * H, r * Math.sin(a));
}
// the veil front sweeps from the top down
const veilFront = t => H * (1 - easeInOutCubic(clamp((t - TL.veil) / TL.veilDur, 0, 1)));
function timeWhenVeil(y) {
  // invert veilFront by bisection
  const target = 1 - clamp(y / H, 0, 1);
  let lo = 0, hi = 1;
  for (let i = 0; i < 18; i++) { const m = (lo + hi) / 2; if (easeInOutCubic(m) < target) lo = m; else hi = m; }
  return TL.veil + lo * TL.veilDur;
}
const bornAt = y => TL.spiral + clamp(y / H, 0, 1) * TL.spiralDur;

// tier layout
const tierInfo = [];
{
  let wsum = 0;
  for (let i = 0; i < NT; i++) {
    const f = i / (NT - 1);               // 0 = top tier
    const yT = H - 0.25 - f * (H - 0.9);
    const L = R * Math.pow(1 - yT / H, 1.0) * 1.04 + 0.12;
    const droop = 0.22 + 0.6 * (L / R);
    const w = L * L + 0.06;
    tierInfo.push({ yT, L, droop, w });
    wsum += w;
  }
  let acc = 0;
  for (const t of tierInfo) { acc += t.w / wsum; t.cdf = acc; }
}
function pickTier() {
  const r = Math.random();
  for (let i = 0; i < NT; i++) if (r <= tierInfo[i].cdf) return i;
  return NT - 1;
}
// a point on a drooping branch layer; t in [0,1] from trunk to tip
function branchPoint(i, t, a, out) {
  const { yT, L, droop } = tierInfo[i];
  const wob = 1 + 0.07 * Math.sin(a * 5 + i * 1.7) + 0.05 * Math.sin(a * 11 + i * 0.6);
  const r = L * wob * t;
  const y = yT - droop * Math.pow(t, 1.7) + (Math.random() - 0.5) * 0.1 * (0.3 + t);
  out.set(Math.cos(a) * r, y, Math.sin(a) * r);
  return out;
}

// where things float when the tree bursts open
const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;
function scatterPoint(out) {
  const r = 2 + Math.sqrt(Math.random()) * 24;
  const a = rand(0, TAU);
  out.set(Math.cos(a) * r, 5 + rand(-1, 1) * (6 + r * 0.25), Math.sin(a) * r);
  return out;
}
const MORPH_GLSL = /* glsl */`
  uniform float uMorph;
  attribute vec3 aScatter;
  float morphAmt(float r){ float m = clamp(uMorph*1.5 - r*0.5, 0.0, 1.0); return m*m*(3.0-2.0*m); }
  vec3 morphPos(vec3 treeP, vec3 s, vec3 r, float t, float m){
    if(m <= 0.0) return treeP;
    vec3 sp = s + vec3(sin(t*0.31 + r.y*20.0), cos(t*0.27 + r.z*20.0), sin(t*0.23 + r.x*20.0)) * 0.45;
    vec3 tang = normalize(vec3(-treeP.z, 0.0, treeP.x) + vec3(1e-4)) * 1.6 * sin(m*3.14159);
    return mix(treeP, sp, m) + tang;
  }`;

const needleCol = col(PALETTE.needle);
const iceCol = col('#d6e4ff');
const goldCol = col(PALETTE.light);
const tmpV = new THREE.Vector3(), tmpF = new THREE.Vector3();

// shared needle shader
const needleVS = /* glsl */`
  uniform float uTime, uScale, uGain;
  uniform vec3 uGold;
  attribute vec3 aFrom; attribute vec2 aTimes; attribute vec3 aColor; attribute vec4 aRand;
  varying vec3 vColor; varying float vAlpha;
  ${MORPH_GLSL}
  void main(){
    float age = uTime - aTimes.x;
    if(age < 0.0){ gl_Position = vec4(2.0,2.0,2.0,1.0); gl_PointSize = 0.0; vAlpha = 0.0; vColor = vec3(0.0); return; }
    float f = clamp(age/1.25, 0.0, 1.0);
    float e = 1.0 - pow(1.0-f, 3.0);
    vec3 swirl = (aRand.xyz - 0.5) * 1.4 * sin(e*3.14159);
    vec3 p = mix(aFrom, position, e) + swirl;
    float lit = smoothstep(aTimes.y, aTimes.y + 0.7, uTime);
    float dtL = uTime - aTimes.y - 0.15;
    float flash = exp(-dtL*dtL*3.5);
    // gentle shimmer once lit
    p += 0.015 * lit * vec3(sin(uTime*1.3 + aRand.x*40.0), 0.0, cos(uTime*1.1 + aRand.y*40.0));
    float m = morphAmt(aRand.x);
    p = morphPos(p, aScatter, aRand.xyz, uTime, m);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    bool glit = aRand.w > 0.94;
    float tw = 0.5 + 0.5*sin(uTime*(2.0 + aRand.x*5.0) + aRand.y*60.0);
    float bright = mix(0.16, 1.0, lit);
    if(glit) bright *= (0.6 + 4.0*tw*tw*lit);
    vColor = mix(aColor, uGold, clamp(flash*1.2, 0.0, 0.92));
    vAlpha = uGain * bright * (0.35 + 0.65*e) * (1.0 + flash*1.2);
    // scattered: becomes a field of glowing dust
    vColor = mix(vColor, vec3(0.72, 0.84, 1.0) * (0.55 + 0.9*aRand.y), m*0.55);
    #ifdef IS_POINTS
      float keep = aRand.y < 0.16 ? 2.6 : 0.0;
      vAlpha *= mix(1.0, keep, m) * mix(1.0, smoothstep(1.5, 6.0, -mv.z), m);
      float size = (0.028 + 0.03*aRand.z) * (glit ? 1.9 : 1.0) * mix(1.0, 1.0 + 6.0*pow(aRand.z, 6.0), m);
      float ps = min(size * uScale / -mv.z, 36.0);
      if(ps < 1.3){ vAlpha *= ps/1.3; ps = 1.3; }
      gl_PointSize = ps;
    #else
      vAlpha *= mix(1.0, aRand.y < 0.08 ? 1.6 : 0.0, m);
    #endif
  }`;
const needleFS = /* glsl */`
  varying vec3 vColor; varying float vAlpha;
  void main(){
    #ifdef IS_POINTS
      float d = length(gl_PointCoord - 0.5);
      if (d > 0.5) discard;   // 圓形外的角落不畫（省效能，外觀不變）
      float a = 1.0 - smoothstep(0.0, 0.5, d);
    #else
      float a = 1.0;
    #endif
    gl_FragColor = vec4(vColor, a * vAlpha);
  }`;
function needleMaterial(points, gain) {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: U.uTime, uScale: U.uScale, uMorph: U.uMorph, uGain: { value: gain }, uGold: { value: goldCol } },
    defines: points ? { IS_POINTS: '' } : {},
    vertexShader: needleVS, fragmentShader: needleFS,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
}

// needles (points)
// 效能：原本 20 萬顆，內建顯示卡負擔太重；減少數量、每顆調亮，總亮度不變
const NEEDLE_N = Number(params.get('needles')) || 130000, NEEDLE_GAIN = 0.075 * Math.pow(200000 / NEEDLE_N, 0.6);   // 光暈會放大亮點，補償略少於等比
const STRAND_N = Number(params.get('strands')) || 42000, STRAND_GAIN = 0.065 * Math.pow(60000 / STRAND_N, 0.6);
const needleUniformsList = [];
{
  const n = Math.round(NEEDLE_N * Q);
  const pos = new Float32Array(n * 3), from = new Float32Array(n * 3), times = new Float32Array(n * 2);
  const colr = new Float32Array(n * 3), rnd = new Float32Array(n * 4), scat = new Float32Array(n * 3);
  const c = new THREE.Color();
  for (let j = 0; j < n; j++) {
    scatterPoint(tmpV); scat.set([tmpV.x, tmpV.y, tmpV.z], j * 3);
    const i = pickTier();
    const a = rand(0, TAU);
    const t = Math.pow(Math.random(), 0.42);
    branchPoint(i, t, a + (Math.random() - 0.5) * 0.05, tmpV);
    pos.set([tmpV.x, tmpV.y, tmpV.z], j * 3);
    const u = clamp(tmpV.y / H, 0, 1);
    orbPath(Math.floor(Math.random() * 3), u, tmpF);
    from.set([tmpF.x + rand(-0.15, 0.15), tmpF.y + rand(-0.15, 0.15), tmpF.z + rand(-0.15, 0.15)], j * 3);
    times.set([bornAt(tmpV.y) + rand(0, 0.12), timeWhenVeil(tmpV.y) + rand(-0.05, 0.12)], j * 2);
    const b = 0.22 + 0.78 * Math.pow(t, 2.2);
    c.copy(needleCol).lerp(iceCol, Math.pow(Math.random(), 4) * t).multiplyScalar(b);
    const w = Math.random();
    if (w > 0.94) c.set(1.0, 0.92, 0.78);
    colr.set([c.r, c.g, c.b], j * 3);
    rnd.set([Math.random(), Math.random(), Math.random(), w], j * 4);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aFrom', new THREE.BufferAttribute(from, 3));
  g.setAttribute('aTimes', new THREE.BufferAttribute(times, 2));
  g.setAttribute('aColor', new THREE.BufferAttribute(colr, 3));
  g.setAttribute('aRand', new THREE.BufferAttribute(rnd, 4));
  g.setAttribute('aScatter', new THREE.BufferAttribute(scat, 3));
  const m = needleMaterial(true, NEEDLE_GAIN);
  needleUniformsList.push(m.uniforms.uGain);
  const pts = new THREE.Points(g, m);
  pts.frustumCulled = false;
  pts.renderOrder = 2;
  treeGroup.add(pts);
}

// needle strands (line segments) — gives the hairy, drooping texture
{
  const n = Math.round(STRAND_N * Q);
  const pos = new Float32Array(n * 6), from = new Float32Array(n * 6), times = new Float32Array(n * 4);
  const colr = new Float32Array(n * 6), rnd = new Float32Array(n * 8), scat = new Float32Array(n * 6);
  const c = new THREE.Color();
  const dir = new THREE.Vector3(), sv = new THREE.Vector3();
  for (let j = 0; j < n; j++) {
    const i = pickTier();
    const a = rand(0, TAU);
    const t = 0.25 + 0.75 * Math.pow(Math.random(), 0.5);
    branchPoint(i, t, a, tmpV);
    dir.set(Math.cos(a) * 0.75 + rand(-0.3, 0.3), -0.6 + rand(-0.25, 0.2), Math.sin(a) * 0.75 + rand(-0.3, 0.3)).normalize();
    const len = 0.06 + 0.26 * Math.random() * t;
    const ex = tmpV.x + dir.x * len, ey = tmpV.y + dir.y * len, ez = tmpV.z + dir.z * len;
    pos.set([tmpV.x, tmpV.y, tmpV.z, ex, ey, ez], j * 6);
    scatterPoint(sv);
    scat.set([sv.x, sv.y, sv.z, sv.x + dir.x * len * 0.7, sv.y + dir.y * len * 0.7, sv.z + dir.z * len * 0.7], j * 6);
    orbPath(Math.floor(Math.random() * 3), clamp(tmpV.y / H, 0, 1), tmpF);
    tmpF.x += rand(-0.2, 0.2); tmpF.z += rand(-0.2, 0.2);
    from.set([tmpF.x, tmpF.y, tmpF.z, tmpF.x + dir.x * len, tmpF.y + dir.y * len, tmpF.z + dir.z * len], j * 6);
    const tb = bornAt(tmpV.y) + rand(0, 0.12), tl = timeWhenVeil(tmpV.y) + rand(-0.05, 0.12);
    times.set([tb, tl, tb, tl], j * 4);
    const b = 0.3 + 0.7 * Math.pow(t, 1.5);
    c.copy(needleCol).lerp(iceCol, Math.pow(Math.random(), 3) * 0.6).multiplyScalar(b);
    colr.set([c.r * 0.6, c.g * 0.6, c.b * 0.6, c.r, c.g, c.b], j * 6);
    const r0 = Math.random(), r1 = Math.random(), r2 = Math.random();
    rnd.set([r0, r1, r2, 0, r0, r1, r2, 0], j * 8);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aFrom', new THREE.BufferAttribute(from, 3));
  g.setAttribute('aTimes', new THREE.BufferAttribute(times, 2));
  g.setAttribute('aColor', new THREE.BufferAttribute(colr, 3));
  g.setAttribute('aRand', new THREE.BufferAttribute(rnd, 4));
  g.setAttribute('aScatter', new THREE.BufferAttribute(scat, 3));
  const m = needleMaterial(false, STRAND_GAIN);
  needleUniformsList.push(m.uniforms.uGain);
  const lines = new THREE.LineSegments(g, m);
  lines.frustumCulled = false;
  lines.renderOrder = 2;
  treeGroup.add(lines);
}

// fairy lights (warm gold twinkles)
{
  const n = Math.round(1900 * Q);
  const pos = new Float32Array(n * 3), times = new Float32Array(n * 2), colr = new Float32Array(n * 3), rnd = new Float32Array(n * 4);
  const scat = new Float32Array(n * 3);
  const white = col('#fff3dc');
  for (let j = 0; j < n; j++) {
    scatterPoint(tmpF); scat.set([tmpF.x, tmpF.y, tmpF.z], j * 3);
    const i = pickTier();
    branchPoint(i, rand(0.7, 1.02), rand(0, TAU), tmpV);
    pos.set([tmpV.x, tmpV.y, tmpV.z], j * 3);
    times.set([0, timeWhenVeil(tmpV.y) + rand(0.1, 1.0)], j * 2);
    const c = Math.random() < 0.68 ? goldCol : white;
    colr.set([c.r, c.g, c.b], j * 3);
    rnd.set([Math.random(), Math.random(), Math.random(), Math.random()], j * 4);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aTimes', new THREE.BufferAttribute(times, 2));
  g.setAttribute('aColor', new THREE.BufferAttribute(colr, 3));
  g.setAttribute('aRand', new THREE.BufferAttribute(rnd, 4));
  g.setAttribute('aScatter', new THREE.BufferAttribute(scat, 3));
  const m = new THREE.ShaderMaterial({
    uniforms: { uTime: U.uTime, uScale: U.uScale, uMorph: U.uMorph },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */`
      uniform float uTime, uScale; attribute vec2 aTimes; attribute vec3 aColor; attribute vec4 aRand;
      varying vec3 vColor; varying float vAlpha;
      ${MORPH_GLSL}
      void main(){
        float on = smoothstep(aTimes.y, aTimes.y + 0.4, uTime);
        if(on <= 0.0){ gl_Position = vec4(2.0,2.0,2.0,1.0); gl_PointSize = 0.0; vAlpha = 0.0; vColor = vec3(0.0); return; }
        float m = morphAmt(aRand.x);
        vec4 mv = modelViewMatrix * vec4(morphPos(position, aScatter, aRand.xyz, uTime, m), 1.0);
        gl_Position = projectionMatrix * mv;
        float tw = 0.5 + 0.5*sin(uTime*(1.2 + aRand.x*3.5) + aRand.y*80.0);
        tw = 0.25 + 0.75*tw*tw;
        vAlpha = on * tw;
        vColor = aColor * (0.8 + 0.8*aRand.z);
        float ps = (0.05 + aRand.w*0.05) * uScale / -mv.z;
        if(ps < 1.5){ vAlpha *= ps/1.5; ps = 1.5; }
        gl_PointSize = min(ps * (0.8 + 0.4*tw) * mix(1.0, 1.7, m), 40.0);
      }`,
    fragmentShader: /* glsl */`
      varying vec3 vColor; varying float vAlpha;
      void main(){ float d = length(gl_PointCoord-0.5); float a = exp(-d*d*28.0) + 0.25*exp(-d*d*8.0); gl_FragColor = vec4(vColor, a*vAlpha); }`,
  });
  const pts = new THREE.Points(g, m);
  pts.frustumCulled = false;
  pts.renderOrder = 3;
  treeGroup.add(pts);
}

// ornaments (glassy baubles)
{
  const n = Math.max(110, Math.round(190 * Q));
  const pal = ['#c42a44', '#d0508c', '#2f5fd0', '#2a9d8f', '#aab6c8', '#c99a45', '#7048c8', '#9fb2e0'].map(col);
  const pos = new Float32Array(n * 3), times = new Float32Array(n * 2), colr = new Float32Array(n * 3), size = new Float32Array(n);
  const scat = new Float32Array(n * 3), rr = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    scatterPoint(tmpF); scat.set([tmpF.x, tmpF.y, tmpF.z], j * 3); rr[j] = Math.random();
    const i = Math.min(NT - 1, pickTier());
    branchPoint(i, rand(0.8, 1.0), rand(0, TAU), tmpV);
    tmpV.y -= 0.06;
    pos.set([tmpV.x, tmpV.y, tmpV.z], j * 3);
    times.set([0, timeWhenVeil(tmpV.y) + rand(0.05, 0.4)], j * 2);
    const c = pal[Math.floor(Math.random() * pal.length)];
    colr.set([c.r, c.g, c.b], j * 3);
    size[j] = rand(0.13, 0.2) * (0.75 + 0.35 * (tierInfo[i].L / R));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aTimes', new THREE.BufferAttribute(times, 2));
  g.setAttribute('aColor', new THREE.BufferAttribute(colr, 3));
  g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  g.setAttribute('aScatter', new THREE.BufferAttribute(scat, 3));
  g.setAttribute('aR', new THREE.BufferAttribute(rr, 1));
  const m = new THREE.ShaderMaterial({
    uniforms: { uTime: U.uTime, uScale: U.uScale, uMorph: U.uMorph },
    vertexShader: /* glsl */`
      uniform float uTime, uScale; attribute vec2 aTimes; attribute vec3 aColor; attribute float aSize; attribute float aR;
      varying vec3 vColor;
      ${MORPH_GLSL}
      void main(){
        float pop = smoothstep(aTimes.y, aTimes.y + 0.45, uTime);
        float s = pop * (1.0 + 0.35*sin(pop*3.14159));
        float m = morphAmt(aR);
        s *= mix(1.0, 2.2, m);
        vec4 mv = modelViewMatrix * vec4(morphPos(position, aScatter, vec3(aR, fract(aR*7.13), fract(aR*3.71)), uTime, m), 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = min(aSize * s * uScale / -mv.z, 90.0);
        if(s <= 0.001) gl_Position = vec4(2.0,2.0,2.0,1.0);
        vColor = aColor;
      }`,
    fragmentShader: /* glsl */`
      varying vec3 vColor;
      void main(){
        vec2 c = gl_PointCoord*2.0 - 1.0; c.y = -c.y;
        float r2 = dot(c,c);
        if(r2 > 1.0) discard;
        vec3 n = vec3(c, sqrt(1.0 - r2));
        vec3 L = normalize(vec3(-0.45, 0.6, 0.65));
        float diff = max(dot(n, L), 0.0);
        float spec = pow(max(dot(reflect(-L, n), vec3(0.0,0.0,1.0)), 0.0), 36.0);
        float spec2 = pow(max(dot(reflect(-normalize(vec3(0.5,-0.3,0.8)), n), vec3(0.0,0.0,1.0)), 0.0), 18.0);
        float rim = pow(1.0 - n.z, 2.5);
        vec3 col = vColor*(0.18 + 0.8*diff) + vec3(1.0)*spec*1.6 + vec3(0.7,0.8,1.0)*spec2*0.25 + vColor*rim*0.9;
        gl_FragColor = vec4(col * 0.85, 1.0);
      }`,
  });
  const orn = new THREE.Points(g, m);
  orn.frustumCulled = false;
  orn.renderOrder = 1;
  treeGroup.add(orn);
}

// ───────────────────────── spark system (GPU particles, ring buffer) ─────────────────────────
class Sparks {
  constructor(max) {
    this.max = max; this.i = 0; this.frameStart = 0; this.n = 0;
    const g = new THREE.BufferGeometry();
    this.a = {
      position: new THREE.BufferAttribute(new Float32Array(max * 3), 3),
      aVel: new THREE.BufferAttribute(new Float32Array(max * 3), 3),
      aColor: new THREE.BufferAttribute(new Float32Array(max * 3), 3),
      aMisc: new THREE.BufferAttribute(new Float32Array(max * 4), 4), // birth, life, size, drag
      aExtra: new THREE.BufferAttribute(new Float32Array(max * 2), 2), // gravity, flicker
    };
    for (const [k, attr] of Object.entries(this.a)) { attr.setUsage(THREE.DynamicDrawUsage); g.setAttribute(k, attr); }
    this.clear(false);
    const m = new THREE.ShaderMaterial({
      uniforms: { uTime: U.uTime, uScale: U.uScale },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */`
        uniform float uTime, uScale;
        attribute vec3 aVel, aColor; attribute vec4 aMisc; attribute vec2 aExtra;
        varying vec3 vColor; varying float vAlpha;
        void main(){
          float age = uTime - aMisc.x;
          if(age < 0.0 || age > aMisc.y){ gl_Position = vec4(2.0,2.0,2.0,1.0); gl_PointSize = 0.0; vAlpha = 0.0; vColor = vec3(0.0); return; }
          float d = aMisc.w;
          float k = d > 0.001 ? (1.0 - exp(-d*age))/d : age;
          vec3 p = position + aVel*k + vec3(0.0, 0.5*aExtra.x*age*age, 0.0);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          float x = age / aMisc.y;
          float fade = (1.0 - x); fade *= fade;
          float fl = 1.0 - aExtra.y * (0.5 + 0.5*sin(uTime*38.0 + aMisc.x*911.0));
          vAlpha = fade * fl * smoothstep(0.0, 0.04, age);
          vColor = aColor;
          float ps = aMisc.z * uScale / -mv.z * (0.55 + 0.45*(1.0 - x));
          if(ps < 1.2){ vAlpha *= ps/1.2; ps = 1.2; }
          gl_PointSize = ps;
        }`,
      fragmentShader: /* glsl */`
        varying vec3 vColor; varying float vAlpha;
        void main(){ float d = length(gl_PointCoord - 0.5); float a = exp(-d*d*22.0); gl_FragColor = vec4(vColor, a*vAlpha); }`,
    });
    this.points = new THREE.Points(g, m);
    this.points.frustumCulled = false;
    this.points.renderOrder = 4;
  }
  clear(upload = true) {
    const m = this.a.aMisc.array;
    for (let i = 0; i < this.max; i++) { m[i * 4] = -1e6; m[i * 4 + 1] = 0; }
    if (upload) for (const attr of Object.values(this.a)) { attr.clearUpdateRanges(); attr.needsUpdate = true; }
    this.n = 0; this.frameStart = this.i;
  }
  emit(x, y, z, vx, vy, vz, c, birth, life, size, drag = 0, grav = 0, flick = 0, gain = 1) {
    const i = this.i; this.i = (i + 1) % this.max; this.n++;
    const a = this.a;
    a.position.array.set([x, y, z], i * 3);
    a.aVel.array.set([vx, vy, vz], i * 3);
    a.aColor.array.set([c.r * gain, c.g * gain, c.b * gain], i * 3);
    a.aMisc.array.set([birth, life, size, drag], i * 4);
    a.aExtra.array.set([grav, flick], i * 2);
  }
  flush() {
    if (!this.n) return;
    const s = this.frameStart, n = this.n, max = this.max;
    for (const attr of Object.values(this.a)) {
      const is = attr.itemSize;
      attr.clearUpdateRanges();
      if (n >= max) attr.addUpdateRange(0, max * is);
      else if (s + n <= max) attr.addUpdateRange(s * is, n * is);
      else { attr.addUpdateRange(s * is, (max - s) * is); attr.addUpdateRange(0, (s + n - max) * is); }
      attr.needsUpdate = true;
    }
    this.n = 0; this.frameStart = this.i;
  }
}

const localSparks = new Sparks(Math.round(90000 * Q) + 20000); // lives in the tree group
treeGroup.add(localSparks.points);
const worldSparks = new Sparks(Math.round(110000 * Q) + 20000); // fireworks
scene.add(worldSparks.points);

// ───────────────────────── 煙火光絲（每顆粒子畫成一條細線：頭在現在的位置，尾巴在 trail 秒前）─────────────────────────
// 運動：v' = -drag·v + g  → 位移 = v0·k + (g/drag)·(t-k)，k = (1-e^{-drag·t})/drag（有終端速度，落下時拉成細雨絲）
const STREAK_GLSL = /* glsl */`
  uniform float uTime;
  attribute vec3 aVel, aColor; attribute vec4 aMisc; attribute vec4 aExtra;
  // aMisc: birth, life, trail, drag   aExtra: grav, flicker, end(0 尾 / 1 頭), headSize
  vec3 streakPos(float ta){
    float d = aMisc.w;
    if(d > 0.001){ float k = (1.0 - exp(-d*ta))/d; return position + aVel*k + vec3(0.0, aExtra.x/d*(ta - k), 0.0); }
    return position + aVel*ta + vec3(0.0, 0.5*aExtra.x*ta*ta, 0.0);
  }
  float streakFade(float age){
    float x = age / aMisc.y;
    float f = 1.0 - smoothstep(0.35, 1.0, x);
    float fl = 1.0 - aExtra.y * step(0.25, x) * (0.5 + 0.5*sin(uTime*45.0 + aMisc.x*977.0 + position.x*31.0));
    return f * fl;
  }`;
class Streaks {
  constructor(max) {
    this.max = max; this.i = 0; this.frameStart = 0; this.n = 0;
    const g = new THREE.BufferGeometry();
    const V = max * 2;
    this.a = {
      position: new THREE.BufferAttribute(new Float32Array(V * 3), 3),
      aVel: new THREE.BufferAttribute(new Float32Array(V * 3), 3),
      aColor: new THREE.BufferAttribute(new Float32Array(V * 3), 3),
      aMisc: new THREE.BufferAttribute(new Float32Array(V * 4), 4),
      aExtra: new THREE.BufferAttribute(new Float32Array(V * 4), 4),
    };
    for (const [k, attr] of Object.entries(this.a)) { attr.setUsage(THREE.DynamicDrawUsage); g.setAttribute(k, attr); }
    const m = this.a.aMisc.array;
    for (let i = 0; i < V; i++) m[i * 4] = -1e6;
    const hide = 'gl_Position = vec4(2.0,2.0,2.0,1.0); vA = 0.0; vC = vec3(0.0);';
    const lineMat = new THREE.ShaderMaterial({
      uniforms: { uTime: U.uTime },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: STREAK_GLSL + /* glsl */`
        varying float vA; varying vec3 vC;
        void main(){
          float age = uTime - aMisc.x;
          if(age < 0.0 || age > aMisc.y){ ${hide} return; }
          float ta = aExtra.z > 0.5 ? age : max(age - aMisc.z, age * 0.4);   // 尾巴不回到中心，中心留空像影片的菊花
          gl_Position = projectionMatrix * modelViewMatrix * vec4(streakPos(ta), 1.0);
          vA = streakFade(age) * aExtra.z * mix(0.3, 1.0, smoothstep(0.04, 0.4, age));   // 尾巴透明、頭最亮；剛炸開時先暗一點，中心不會糊成光球
          vC = aColor;
        }`,
      fragmentShader: /* glsl */`varying float vA; varying vec3 vC; void main(){ gl_FragColor = vec4(vC, vA); }`,
    });
    const headMat = new THREE.ShaderMaterial({
      uniforms: { uTime: U.uTime, uScale: U.uScale },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: STREAK_GLSL + /* glsl */`
        uniform float uScale; varying float vA; varying vec3 vC;
        void main(){
          float age = uTime - aMisc.x;
          if(aExtra.z < 0.5 || aExtra.w <= 0.0 || age < 0.0 || age > aMisc.y){ ${hide} gl_PointSize = 0.0; return; }
          vec4 mv = modelViewMatrix * vec4(streakPos(age), 1.0);
          gl_Position = projectionMatrix * mv;
          float ps = aExtra.w * uScale / -mv.z;
          vA = streakFade(age) * smoothstep(0.05, 0.3, age);
          if(ps < 1.5){ vA *= ps / 1.5; ps = 1.5; }
          gl_PointSize = ps;
          vC = aColor;
        }`,
      fragmentShader: /* glsl */`varying float vA; varying vec3 vC;
        void main(){ float d = length(gl_PointCoord - 0.5); gl_FragColor = vec4(vC, exp(-d*d*28.0) * vA); }`,
    });
    this.lines = new THREE.LineSegments(g, lineMat);
    this.heads = new THREE.Points(g, headMat);
    for (const o of [this.lines, this.heads]) { o.frustumCulled = false; o.renderOrder = 4; scene.add(o); }
  }
  clear() {
    const m = this.a.aMisc.array;
    for (let i = 0; i < this.max * 2; i++) m[i * 4] = -1e6;
    for (const attr of Object.values(this.a)) { attr.clearUpdateRanges(); attr.needsUpdate = true; }
    this.n = 0; this.frameStart = this.i;
  }
  // p 起點, v 初速, c 顏色, birth, life, trail 尾巴長度(秒), drag, grav, flick 閃爍, head 頭部亮點大小, gain 亮度
  emit(p, v, c, birth, life, trail, drag, grav, flick = 0, head = 0, gain = 1) {
    const i = this.i; this.i = (i + 1) % this.max; this.n++;
    const a = this.a;
    for (let e = 0; e < 2; e++) {
      const j = i * 2 + e;
      a.position.array.set([p.x, p.y, p.z], j * 3);
      a.aVel.array.set([v.x, v.y, v.z], j * 3);
      a.aColor.array.set([c.r * gain, c.g * gain, c.b * gain], j * 3);
      a.aMisc.array.set([birth, life, trail, drag], j * 4);
      a.aExtra.array.set([grav, flick, e, head], j * 4);
    }
  }
  flush() {
    if (!this.n) return;
    const s = this.frameStart, n = this.n, max = this.max;
    for (const attr of Object.values(this.a)) {
      const is = attr.itemSize * 2;
      attr.clearUpdateRanges();
      if (n >= max) attr.addUpdateRange(0, max * is);
      else if (s + n <= max) attr.addUpdateRange(s * is, n * is);
      else { attr.addUpdateRange(s * is, (max - s) * is); attr.addUpdateRange(0, (s + n - max) * is); }
      attr.needsUpdate = true;
    }
    this.n = 0; this.frameStart = this.i;
  }
}
const fwStreaks = new Streaks(Math.round(26000 * (isMobile ? 0.5 : 1)));

// ───────────────────────── orbs ─────────────────────────
const orbCount = 4; // 3 spiral orbs + solo
const orbPos = new Float32Array(orbCount * 3), orbAlpha = new Float32Array(orbCount);
const orbGeo = new THREE.BufferGeometry();
orbGeo.setAttribute('position', new THREE.BufferAttribute(orbPos, 3).setUsage(THREE.DynamicDrawUsage));
orbGeo.setAttribute('aAlpha', new THREE.BufferAttribute(orbAlpha, 1).setUsage(THREE.DynamicDrawUsage));
const orbs = new THREE.Points(orbGeo, new THREE.ShaderMaterial({
  uniforms: { uScale: U.uScale },
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  vertexShader: /* glsl */`
    uniform float uScale; attribute float aAlpha; varying float vA;
    void main(){ vec4 mv = modelViewMatrix*vec4(position,1.0); gl_Position = projectionMatrix*mv; vA = aAlpha;
      gl_PointSize = aAlpha > 0.0 ? 1.1 * uScale / -mv.z : 0.0; }`,
  fragmentShader: /* glsl */`
    varying float vA;
    void main(){ float d = length(gl_PointCoord-0.5)*2.0;
      float core = exp(-d*d*60.0), halo = exp(-d*d*7.0)*0.35;
      vec3 c = vec3(1.0,0.97,0.9)*core*3.0 + vec3(1.0,0.8,0.5)*halo;
      gl_FragColor = vec4(c, vA); }`,
}));
orbs.frustumCulled = false;
orbs.renderOrder = 6;
treeGroup.add(orbs);
const orbPrev = Array.from({ length: orbCount }, () => new THREE.Vector3());
const orbHas = new Array(orbCount).fill(false);

function orbIntroPos(k, s, out) {
  // fly in from afar, circling toward the base of the spiral
  const e = easeOutCubic(s);
  const r = THREE.MathUtils.lerp(14, R + 1.5, e);
  const a = k * TAU / 3 - (1 - e) * TAU * 1.1;
  return out.set(r * Math.cos(a), 0.3 + 0.5 * Math.sin(s * Math.PI) * (k === 1 ? 1.4 : 1), r * Math.sin(a));
}

// solo orb & ribbon
const ribbonR = u => (R * 1.12 + 0.6) * Math.pow(1 - u, 0.95) + 0.22;
function ribbonPath(u, out = new THREE.Vector3()) {
  const r = ribbonR(u);
  const a = 0.6 + u * TAU * 3;
  return out.set(r * Math.cos(a), -0.05 + u * (H + 0.25) + 0.25 * Math.sin(a + 0.9) * (1 - u), r * Math.sin(a));
}
const ribbonMat = new THREE.ShaderMaterial({
  uniforms: { uProg: { value: 0 }, uTime: U.uTime, uFade: { value: 0 } },
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  vertexShader: /* glsl */`attribute float aU; varying float vU; void main(){ vU = aU; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: /* glsl */`
    uniform float uProg, uTime, uFade; varying float vU;
    void main(){
      if(vU > uProg) discard;
      float head = exp(-(uProg - vU)*18.0);
      float a = (0.45 + 1.4*head) * uFade * (0.85 + 0.15*sin(vU*300.0 - uTime*6.0));
      gl_FragColor = vec4(mix(vec3(0.95,0.95,1.0), vec3(1.0,0.85,0.6), head), a);
    }`,
});
{
  const n = 1400;
  const pos = new Float32Array(n * 3), uu = new Float32Array(n);
  for (let i = 0; i < n; i++) { const u = i / (n - 1); ribbonPath(u, tmpV); pos.set([tmpV.x, tmpV.y, tmpV.z], i * 3); uu[i] = u; }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aU', new THREE.BufferAttribute(uu, 1));
  const ribbon = new THREE.Line(g, ribbonMat);
  ribbon.frustumCulled = false;
  ribbon.renderOrder = 5;
  treeGroup.add(ribbon);
}

// star on top
function makeStarTexture() {
  const s = 512, c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d');
  g.globalCompositeOperation = 'lighter';
  const cx = s / 2;
  const rg = g.createRadialGradient(cx, cx, 0, cx, cx, cx * 0.5);
  rg.addColorStop(0, 'rgba(255,255,255,1)');
  rg.addColorStop(0.07, 'rgba(255,248,228,0.95)');
  rg.addColorStop(0.22, 'rgba(255,214,150,0.32)');
  rg.addColorStop(1, 'rgba(255,190,120,0)');
  g.fillStyle = rg; g.fillRect(0, 0, s, s);
  const spike = (ang, len, w, a) => {
    g.save(); g.translate(cx, cx); g.rotate(ang);
    const lg = g.createLinearGradient(-len, 0, len, 0);
    lg.addColorStop(0, 'rgba(255,240,210,0)');
    lg.addColorStop(0.5, `rgba(255,252,244,${a})`);
    lg.addColorStop(1, 'rgba(255,240,210,0)');
    g.fillStyle = lg;
    g.beginPath(); g.moveTo(-len, 0); g.quadraticCurveTo(0, -w, len, 0); g.quadraticCurveTo(0, w, -len, 0); g.fill();
    g.restore();
  };
  spike(0, cx * 0.98, 9, 1);
  spike(Math.PI / 2, cx * 0.72, 8, 1);
  spike(Math.PI / 4, cx * 0.32, 5, 0.6);
  spike(-Math.PI / 4, cx * 0.32, 5, 0.6);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
const starMat = new THREE.SpriteMaterial({
  map: makeStarTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true,
  color: new THREE.Color(1.8, 1.7, 1.5), fog: false,
});
const star = new THREE.Sprite(starMat);
star.position.set(0, H + 0.42, 0);
star.scale.setScalar(0.0001);
star.renderOrder = 7;
treeGroup.add(star);
const topSpike = new THREE.Mesh(
  new THREE.ConeGeometry(0.06, 0.9, 8),
  new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 1.5, 1.3) }),
);
topSpike.position.set(0, H - 0.05, 0);
topSpike.scale.setScalar(0.0001);
treeGroup.add(topSpike);

// ───────────────────────── greeting text ─────────────────────────
const l1 = document.querySelector('.line.l1');
const l2 = document.querySelector('.line.l2');
const pen = document.getElementById('pen');
function applyGreeting() {
  l1.textContent = SETTINGS.msg;
  l2.textContent = SETTINGS.to;
  // 空白的那一行就整行隱藏
  l1.parentElement.style.display = SETTINGS.msg ? '' : 'none';
  l2.parentElement.style.display = SETTINGS.to ? '' : 'none';
}
applyGreeting();
function writeProgress(el, t0, dur, t) {
  const p = easeInOutCubic(clamp((t - t0) / dur, 0, 1));
  el.style.setProperty('--p', `${-12 + p * 124}%`);
  return p;
}

// ───────────────────────── fireworks（照影片一：細光絲菊花、金色垂柳雨、銀色閃爍、光環）─────────────────────────
const C = h => col(h);
const FW = {
  gold: [C('#ffd9a0'), C('#ffe6bf'), C('#ffcf8a')],
  champagne: [C('#fff1d6'), C('#ffe2b0'), C('#fff8ec')],
  silver: [C('#eef3ff'), C('#dfe8ff'), C('#ffffff')],
  willow: [C('#ffb75e'), C('#ffc77a'), C('#ffd79a')],
  rose: [C('#ffc2d2'), C('#ffe3ea'), C('#fff1e0')],
  ice: [C('#bfe6ff'), C('#e4f4ff'), C('#ffffff')],
};
const FW_TYPES = ['peony', 'peony', 'willow', 'silver', 'peony', 'ring', 'double', 'willow', 'silver'];
const rockets = [];
let nextLaunch = 0, fwSeq = 0;
const _fv = new THREE.Vector3(), _fa = new THREE.Vector3(), _fb = new THREE.Vector3();
const pick = arr => arr[Math.floor(Math.random() * arr.length)];
function launchRocket(t) {
  const side = Math.random() < 0.5 ? -1 : 1;
  const center = Math.random() < 0.12;
  // 依照目前鏡頭的方向，放在樹的後方左右兩側：不管滑鼠轉到哪個角度，煙火都在畫面裡
  const camAz = Math.atan2(camera.position.x - CAM_TARGET.x, camera.position.z - CAM_TARGET.z);
  const lat = center ? rand(-4, 4) : side * rand(13, 38), depth = rand(45, 75);
  const fx = -Math.sin(camAz), fz = -Math.cos(camAz);   // 鏡頭往前
  const rx = Math.cos(camAz), rz = -Math.sin(camAz);    // 鏡頭右邊
  const x = rx * lat + fx * depth, z = rz * lat + fz * depth;
  const p0 = new THREE.Vector3(x, groundH(x, z) - 1, z);
  const apexY = center ? rand(30, 34) : rand(17, 30);              // 大約在樹頂高度附近綻放，跟影片一樣
  const g = 9;
  const tb = rand(1.1, 1.5);               // 上升時間
  const vy = (apexY - p0.y) / tb + 0.5 * g * tb;
  const v = new THREE.Vector3(rand(-1.2, 1.2), vy, rand(-0.8, 0.8));
  const type = FW_TYPES[fwSeq++ % FW_TYPES.length];
  rockets.push({ p0, v, t0: t, tb, g, type });
  // 上升的細線（淡淡的）
  fwStreaks.emit(p0, v, warm, t, tb, 0.22, 0, -g, 0, 0.05, 0.55);
}
function rocketPos(r, tt, out) {
  return out.copy(r.p0).addScaledVector(r.v, tt).setY(r.p0.y + r.v.y * tt - 0.5 * r.g * tt * tt);
}
// 均勻球面方向（費氏螺旋 + 微抖動）
function sphereDir(i, n, out) {
  const y = 1 - 2 * (i + 0.5) / n, rr = Math.sqrt(1 - y * y), th = i * 2.39996 + rand(-0.06, 0.06);
  return out.set(Math.cos(th) * rr, y, Math.sin(th) * rr);
}
const Kq = isMobile ? 0.55 : 1;
function flash(p, c, t, n = 6, size = 0.35) {
  for (let i = 0; i < n; i++)
    worldSparks.emit(p.x, p.y, p.z, rand(-1, 1), rand(-1, 1), rand(-1, 1), c, t, rand(0.08, 0.18), size, 3, 0, 0, 1.4);
}
function burst(p, type, t) {
  if (type === 'peony') {
    // 金色菊花：數百條細光絲從中心放射，頭有亮點，之後慢慢垂落
    const pal = Math.random() < 0.5 ? FW.gold : FW.champagne;
    const n = Math.round(rand(420, 520) * Kq), sp = rand(10.5, 12.5);
    for (let i = 0; i < n; i++) {
      sphereDir(i, n, _fv).multiplyScalar(sp * rand(0.9, 1.04));
      fwStreaks.emit(p, _fv, pick(pal), t, rand(2.0, 2.7), rand(0.4, 0.55), 1.7, -3.2, Math.random() < 0.25 ? 0.7 : 0, 0.06, 1.05);
    }
    flash(p, pal[2], t);
  } else if (type === 'willow') {
    // 金色垂柳：速度慢、尾巴長，落下時拉成一條條金色細雨
    const n = Math.round(rand(240, 300) * Kq), sp = rand(8.5, 10);
    for (let i = 0; i < n; i++) {
      sphereDir(i, n, _fv).multiplyScalar(sp * rand(0.85, 1.05));
      fwStreaks.emit(p, _fv, pick(FW.willow), t, rand(3.4, 4.4), rand(1.0, 1.4), 1.25, -5.5, 0.15, 0.04, 1.0);
    }
    flash(p, FW.gold[1], t, 14);
  } else if (type === 'silver') {
    // 銀白菊花，尾端閃爍
    const pal = Math.random() < 0.7 ? FW.silver : FW.ice;
    const n = Math.round(rand(460, 560) * Kq), sp = rand(11, 13);
    for (let i = 0; i < n; i++) {
      sphereDir(i, n, _fv).multiplyScalar(sp * rand(0.92, 1.03));
      fwStreaks.emit(p, _fv, pick(pal), t, rand(2.2, 3.0), rand(0.32, 0.42), 1.9, -2.6, 0.95, 0.08, 1.0);
    }
    flash(p, pal[2], t);
  } else if (type === 'ring') {
    // 光環：一圈朝向鏡頭附近、略微傾斜的環 + 少量內圈光點
    const pal = Math.random() < 0.6 ? FW.gold : FW.rose;
    const n = Math.round(200 * Kq), sp = rand(10, 11.5);
    const tilt = new THREE.Quaternion().setFromEuler(new THREE.Euler(rand(-0.6, 0.6), rand(-0.5, 0.5), rand(0, TAU)));
    for (let i = 0; i < n; i++) {
      const a = i / n * TAU;
      _fv.set(Math.cos(a), Math.sin(a), rand(-0.04, 0.04)).applyQuaternion(tilt).multiplyScalar(sp * rand(0.97, 1.02));
      fwStreaks.emit(p, _fv, pick(pal), t, rand(2.0, 2.6), 0.4, 1.7, -2.6, 0.3, 0.05, 0.85);
    }
    for (let i = 0; i < 90 * Kq; i++) {
      sphereDir(i, 90, _fv).multiplyScalar(rand(2, 4));
      fwStreaks.emit(p, _fv, pick(FW.champagne), t, rand(1.2, 1.6), 0.25, 1.8, -2, 0.8, 0.06, 0.8);
    }
    flash(p, pal[2], t);
  } else if (type === 'double') {
    // 雙層：外圈金、內圈銀，內圈稍晚炸開
    const n = Math.round(380 * Kq), sp = rand(11, 12.5);
    for (let i = 0; i < n; i++) {
      sphereDir(i, n, _fv).multiplyScalar(sp * rand(0.93, 1.03));
      fwStreaks.emit(p, _fv, pick(FW.gold), t, rand(2.0, 2.6), 0.45, 1.7, -3, 0.2, 0.06, 1.05);
    }
    const m = Math.round(200 * Kq);
    for (let i = 0; i < m; i++) {
      sphereDir(i, m, _fv).multiplyScalar(sp * 0.5 * rand(0.92, 1.04));
      fwStreaks.emit(p, _fv, pick(FW.silver), t + 0.12, rand(1.8, 2.3), 0.3, 1.9, -2.5, 0.9, 0.07, 1.0);
    }
    flash(p, FW.champagne[2], t);
  }
}

// ───────────────────────── photo frames（拍立得相框） ─────────────────────────
const greetEl = document.getElementById('greet');
const photoRoot = new THREE.Group();
scene.add(photoRoot);
const { POLAROID } = Photos;
const frameGeo = new THREE.PlaneGeometry(POLAROID.w, POLAROID.h);
const photoGeo = new THREE.PlaneGeometry(POLAROID.photo, POLAROID.photo);
photoGeo.translate(0, POLAROID.h / 2 - POLAROID.inset - POLAROID.photo / 2, 0.004);
const canvasTex = c => { const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t; };
const placeholderTex = canvasTex(Photos.placeholderCanvas());
let photoTextures = [];
let photoRecs = [];   // { key, orig, crop, canvas }，跟 photoTextures 一一對應
let frames = [];
let focused = null;

// 每張相框下方的字：個別設定存在本機（第幾張 → 文字），沒設定的用預設文字
const CAPTIONS_KEY = 'xmas-captions';
let captions = PUBLIC ? {} : (() => { try { return JSON.parse(localStorage.getItem(CAPTIONS_KEY) || '{}'); } catch { return {}; } })();
const captionFor = i => (Object.prototype.hasOwnProperty.call(captions, i) ? captions[i] : SETTINGS.caption);
// 同樣文字的相框共用一個材質
const borderMats = new Map();
// 寫字區（相框下緣那一條）的光暈強度：0 = 不發光、1 = 跟白框一樣
const CAPTION_GLOW = 0;
const CAPTION_STRIP = (POLAROID.h - POLAROID.inset - POLAROID.photo) / POLAROID.h;   // 貼圖 uv.y 從下往上
// 減弱的範圍從寫字區往上延伸到照片下緣一段，平順過渡，字上方才不會被上面的光暈蓋白
const CAPTION_FADE = 0.45;   // 往上延伸多少（相框高度的比例）
// 貼圖取樣偏向較清楚的那一層（mipmap LOD bias）：相框縮小或放大檢視時，字和照片不會被模糊的小圖層混糊
const TEX_BIAS = { value: -0.9 };
function sharpMap(shader) {
  shader.uniforms.uTexBias = TEX_BIAS;
  shader.fragmentShader = 'uniform float uTexBias;\n' + shader.fragmentShader.replace('#include <map_fragment>', `
    #ifdef USE_MAP
      diffuseColor *= texture2D( map, vMapUv, uTexBias );
    #endif`);
}
const CAP_U = { glow: { value: CAPTION_GLOW }, fade: { value: CAPTION_FADE } };
function captionGlowMask(shader) {
  sharpMap(shader);
  shader.uniforms.uCapGlow = CAP_U.glow; shader.uniforms.uCapFade = CAP_U.fade;
  shader.fragmentShader = 'uniform float uCapGlow, uCapFade;\n' + shader.fragmentShader.replace('#include <opaque_fragment>', `#include <opaque_fragment>
    gl_FragColor.a = mix(uCapGlow, 1.0, smoothstep(${(CAPTION_STRIP - 0.01).toFixed(4)}, ${CAPTION_STRIP.toFixed(4)} + uCapFade, vMapUv.y));`);
}
// 照片本身：下緣一段的光暈也跟著減弱（照片 uv.y 0 = 照片下緣）
const PHOTO_FADE = CAPTION_FADE * POLAROID.h / POLAROID.photo;
function photoGlowMask(shader) {
  sharpMap(shader);
  shader.uniforms.uCapGlow = CAP_U.glow; shader.uniforms.uCapFade = CAP_U.fade;
  shader.fragmentShader = 'uniform float uCapGlow, uCapFade;\n' + shader.fragmentShader.replace('#include <opaque_fragment>', `#include <opaque_fragment>
    gl_FragColor.a = mix(uCapGlow, 1.0, smoothstep(0.0, uCapFade * ${(POLAROID.h / POLAROID.photo).toFixed(4)}, vMapUv.y));`);
}
function borderMaterial(text) {
  let m = borderMats.get(text);
  if (!m) {
    const cv = Photos.borderCanvas(text);
    const tex = canvasTex(cv);
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    m = new THREE.MeshBasicMaterial({ map: tex, alphaTest: 0.5, side: THREE.DoubleSide, color: new THREE.Color(1, 1, 1), fog: false });
    m.onBeforeCompile = captionGlowMask;
    m.customProgramCacheKey = () => 'polaroid-caption-glow';
    borderMats.set(text, m);
    // 字型下載完成後再畫一次（第一次可能還是備用字型）
    // 字型還沒載入就先用備用字型畫，載入後再重畫一次（字型已就緒時不重畫，避免重複上傳貼圖造成卡頓）
    if (text && document.fonts?.check && !document.fonts.check(Photos.captionFont(text, 80), text))
      Photos.loadCaptionFont(text).then(() => { if (borderMats.get(text) === m) { Photos.borderCanvas(text, cv); tex.needsUpdate = true; } });
  }
  return m;
}
function refreshBorder() {
  const old = [...borderMats.values()];
  borderMats.clear();
  for (const f of frames) f.border.material = borderMaterial(captionFor(f.index));
  for (const m of old) { m.map?.dispose(); m.dispose(); }
}
function setCaption(f, text) {
  if (text === null) delete captions[f.index]; else captions[f.index] = text;
  localStorage.setItem(CAPTIONS_KEY, JSON.stringify(captions));
  refreshBorder();
  scheduleSync();
}

function buildFrames() {
  for (const f of frames) { photoRoot.remove(f.group); f.photoMat.dispose(); }
  frames = [];
  focused = null;
  const nPhotos = photoTextures.length;
  const N = nPhotos ? clamp(nPhotos, 16, Photos.MAX_PHOTOS) : 16;
  const placed = [];
  const m4 = new THREE.Matrix4(), up = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < N; i++) {
    const group = new THREE.Group();
    const photoMat = new THREE.MeshBasicMaterial({
      map: nPhotos ? photoTextures[i % nPhotos] : placeholderTex, side: THREE.DoubleSide,
      color: new THREE.Color(0.9, 0.9, 0.9), fog: false,
    });
    photoMat.onBeforeCompile = photoGlowMask;
    photoMat.customProgramCacheKey = () => 'polaroid-photo-glow';
    const border = new THREE.Mesh(frameGeo, borderMaterial(captionFor(i)));
    const photo = new THREE.Mesh(photoGeo, photoMat);
    group.add(border, photo);
    group.renderOrder = 1;
    photoRoot.add(group);

    // 掛在樹上的位置（treeGroup 座標）
    const u = (i + 0.5) / N;
    const y = 1.2 + u * 7.3;
    const a = i * 2.39996 + 0.4;
    const r = R * (1 - y / H) * 1.04 + 0.28;
    const tp = new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r);
    const tq = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.12, Math.atan2(Math.cos(a), Math.sin(a)), rand(-0.15, 0.15), 'YXZ'));
    const ts = 0.62 - u * 0.22;

    const f = { group, photoMat, border, index: i, tp, tq, ts, sp: new THREE.Vector3(), sq: new THREE.Quaternion(), ss: 1,
      tilt: new THREE.Euler(rand(-0.35, 0.35), rand(-0.45, 0.45), rand(-0.3, 0.3)),
      litAt: timeWhenVeil(y) + 0.3, delay: Math.random(), phase: rand(0, TAU), focus: 0 };
    border.userData.frame = photo.userData.frame = f;
    frames.push(f);
  }
  placeScatter();
}

// 散開時相框散落在 3D 空間裡，360 度圍繞著樹（世界座標，跟樹的旋轉一起轉）。
// 用「最佳候選點」取樣讓每個方向都有照片、彼此不重疊；用滑鼠轉視角會看到不同的照片。
function placeScatter() {
  const placed = [];
  frames.forEach(f => {
    const ss = rand(1.6, 3.0);
    let best = null, bestScore = -Infinity;
    for (let k = 0; k < 50; k++) {
      const r = 3.5 + Math.sqrt(Math.random()) * 12;
      const a = rand(0, TAU);
      const p = new THREE.Vector3(Math.cos(a) * r, rand(0.3, 11.5), Math.sin(a) * r);
      const score = placed.reduce((m, q) => Math.min(m, p.distanceTo(q.p) - (ss + q.ss) * 0.6), 99);
      if (score > bestScore) { bestScore = score; best = p; }
    }
    placed.push({ p: best, ss });
    f.sp.copy(best);
    f.ss = ss;
    f.sq.setFromEuler(f.tilt);
  });
}

// 照片、裁切、相框文字、祝福語 → 自動存一份到專案資料夾的 photos/（需用 serve.mjs 開啟）
let syncTimer = 0, syncChain = Promise.resolve(), syncWarned = false;
function scheduleSync() {
  if (PUBLIC) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    const recs = photoRecs.slice();
    const extra = { settings: { msg: SETTINGS.msg, to: SETTINGS.to, caption: SETTINGS.caption }, captions: { ...captions } };
    syncChain = syncChain.then(() => Photos.saveToFolder(recs, extra)).catch(e => {
      console.warn('無法存到資料夾', e);
      if (!syncWarned) { syncWarned = true; toast('照片已存在瀏覽器，但沒辦法存進資料夾（請用 serve.mjs 開啟）', 6000); }
    });
  }, 600);
}
// 這個瀏覽器還沒有照片時，從資料夾還原（照片、裁切、文字設定）
async function restoreFromFolder() {
  const m = await Photos.fetchFolderManifest();
  if (!m) return false;
  if (m.settings && !localStorage.getItem('xmas-settings')) {
    Object.assign(SETTINGS, m.settings);
    localStorage.setItem('xmas-settings', JSON.stringify(SETTINGS));
    applyGreeting();
  }
  if (m.captions && !localStorage.getItem(CAPTIONS_KEY)) {
    captions = { ...m.captions };
    localStorage.setItem(CAPTIONS_KEY, JSON.stringify(captions));
  }
  return m.photos.length ? (await Photos.importFromFolder(m)) > 0 : false;
}
let restoreTried = false;
// 相框文字的字型先載好再畫（最多等 4 秒），之後就不用整批重畫
async function captionFontsReady() {
  const texts = [...new Set([...Object.values(captions), SETTINGS.caption])].filter(Boolean);
  await Promise.race([Promise.all(texts.map(Photos.loadCaptionFont)), new Promise(r => setTimeout(r, 4000))]);
}
// 預先準備：著色器先編譯、貼圖分批（每格一張）先送進顯示卡，第一次出現時才不會卡一下
const texQueue = [];
function warmUp(textures = []) {
  for (const t of textures) if (t && !texQueue.includes(t)) texQueue.push(t);
  renderer.compileAsync?.(scene, camera).catch(() => {});
}
// 公開版：直接讀網站裡的照片和文字（同時下載，比較快）
async function loadPublicPhotos() {
  const m = await Photos.fetchFolderManifest();
  if (!m) return [];
  if (m.settings) { Object.assign(SETTINGS, m.settings); applyGreeting(); }
  if (m.captions) captions = { ...m.captions };
  const recs = await Promise.all(m.photos.slice(0, Photos.MAX_PHOTOS).map(async p => {
    try {
      const r = await fetch(`photos/${encodeURIComponent(p.file)}`);
      return r.ok ? { orig: await r.blob(), crop: { ...Photos.DEFAULT_CROP, ...(p.crop || {}) }, file: p.file } : null;
    } catch { return null; }
  }));
  return recs.filter(Boolean);
}
// 照片貼圖解析度：放大檢視時也清楚
const PHOTO_TEX = isMobile ? 768 : 1024;
async function loadPhotoTextures({ sync = false } = {}) {
  if (PUBLIC) restoreTried = true;
  let recs = PUBLIC ? await loadPublicPhotos() : await Photos.loadPhotos();
  if (!recs.length && !restoreTried) {
    restoreTried = true;
    if (await restoreFromFolder()) { recs = await Photos.loadPhotos(); toast(`已從資料夾還原 ${recs.length} 張照片`); }
  }
  restoreTried = true;
  for (const t of photoTextures) t.dispose();
  photoTextures = [];
  photoRecs = [];
  const list = recs.slice(0, Photos.MAX_PHOTOS);
  const canvases = await Promise.all(list.map(rec => Photos.photoCanvas(rec, PHOTO_TEX).catch(e => { console.warn(e); return null; })));
  list.forEach((rec, i) => {
    if (!canvases[i]) return;
    rec.canvas = canvases[i];
    const tex = canvasTex(rec.canvas);
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    photoTextures.push(tex);
    photoRecs.push(rec);
  });
  await captionFontsReady();
  buildFrames();
  refreshBorder();
  warmUp([...photoTextures, ...[...borderMats.values()].map(m => m.map)]);
  holdAdapt(2500);
  if (sync || photoRecs.length) scheduleSync();
}

const _mA = new THREE.Matrix4(), _mB = new THREE.Matrix4();
const _pA = new THREE.Vector3(), _pB = new THREE.Vector3(), _pF = new THREE.Vector3();
const _qA = new THREE.Quaternion(), _qB = new THREE.Quaternion(), _qD = new THREE.Quaternion();
const _sA = new THREE.Vector3(), _sB = new THREE.Vector3(), _one = new THREE.Vector3(1, 1, 1), _up = new THREE.Vector3(0, 1, 0);
const _e = new THREE.Euler();
function updateFrames(t, dt) {
  spinGroup.updateMatrixWorld();
  for (const bm of borderMats.values()) bm.color.setScalar(0.95 + 0.1 * morph);
  bloom.strength = 0.65 - 0.33 * morph;
  bloom.threshold = 0.32 + 0.3 * morph;
  const halfH = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  let maxFocus = 0;
  for (const f of frames) {
    const appear = smooth(f.litAt, f.litAt + 0.6, t);
    let m = clamp(morph * 1.4 - f.delay * 0.4, 0, 1);
    m = m * m * (3 - 2 * m);
    // 樹上
    _mA.compose(f.tp, f.tq, _sA.set(1, 1, 1).multiplyScalar(Math.max(f.ts * appear, 1e-4)));
    _mA.premultiply(treeGroup.matrixWorld).decompose(_pA, _qA, _sA);
    // 飄浮（加一點漂移）
    _pB.copy(f.sp);
    _pB.y += Math.sin(t * 0.5 + f.phase) * 0.3;
    _pB.x += Math.sin(t * 0.33 + f.phase * 2) * 0.2;
    _pB.applyMatrix4(spinGroup.matrixWorld);
    // 永遠轉向鏡頭（不會看到背面），再加上各自的歪斜和輕微晃動
    _mB.lookAt(camera.position, _pB, _up);
    _qD.setFromEuler(_e.set(Math.sin(t * 0.4 + f.phase) * 0.06, Math.sin(t * 0.3 + f.phase) * 0.1, Math.sin(t * 0.35 + f.phase * 3) * 0.05));
    _qB.setFromRotationMatrix(_mB).multiply(f.sq).multiply(_qD);
    _sB.copy(_one).multiplyScalar(f.ss);

    const g = f.group;
    g.position.lerpVectors(_pA, _pB, m);
    g.position.y += Math.sin(m * Math.PI) * 1.4;
    g.quaternion.slerpQuaternions(_qA, _qB, m);
    g.scale.lerpVectors(_sA, _sB, m);

    // 放大檢視
    f.focus += ((focused === f ? 1 : 0) - f.focus) * (1 - Math.exp(-dt * 6));
    if (f.focus > 0.001) {
      const dist = 6;
      const viewH = 2 * halfH * dist, viewW = viewH * camera.aspect;
      const s = Math.min(0.72 * viewH / POLAROID.h, 0.86 * viewW);
      camera.getWorldDirection(_pF).multiplyScalar(dist).add(camera.position);
      const k = f.focus * f.focus * (3 - 2 * f.focus);
      g.position.lerp(_pF, k);
      g.quaternion.slerp(camera.quaternion, k);
      g.scale.lerp(_sB.set(s, s, s), k);
      g.renderOrder = 10;
    } else g.renderOrder = 1;
    g.visible = g.scale.x > 0.002;
    maxFocus = Math.max(maxFocus, f.focus);
  }
  greetEl.style.opacity = String(1 - 0.9 * maxFocus);
}

// ───────────────────────── mode: 聚合（樹） / 散開 ─────────────────────────
let morph = 0;
let spinTarget = 0;
const mode = { open: false };
const $ = id => document.getElementById(id);
function setOpen(open) {
  if (mode.open === open) return;
  mode.open = open;
  if (!open) focused = null;
  $('btn-mode').classList.toggle('on', open);
  $('btn-mode').title = open ? '聚合成樹（空白鍵）' : '散開（空白鍵）';
}
function toggleFocus(f) { focused = (focused === f || !f) ? null : f; }

// 側邊「相框文字」按鈕：已放大某張照片就直接改那張；否則進入挑選模式，點一張相框來改
const capBtn = $('btn-caption'), capPanel = $('cap-panel'), capInput = $('cap-input');
let capTarget = null;
let pickMode = null;   // null | 'caption' | 'crop'：按側邊按鈕後，點一張相框
function setPickMode(m) {
  pickMode = m;
  capBtn.classList.toggle('on', m === 'caption');
  cropBtn.classList.toggle('on', m === 'crop');
  canvas.style.cursor = m ? 'crosshair' : '';
}
const cropBtn = $('btn-crop');
function openCaptionEditor(f) {
  setPickMode(null);
  capTarget = f;
  capInput.value = captionFor(f.index);
  capPanel.classList.add('show');
  capInput.focus();
  capInput.select();
}
capBtn.addEventListener('click', () => {
  if (pickMode === 'caption') { setPickMode(null); toastEl.classList.remove('show'); return; }
  if (focused) { openCaptionEditor(focused); return; }
  setPickMode('caption');
  toast('點一張相框來修改它下方的字（再按一次按鈕或 Esc 取消）', 6000);
});
const closeCap = () => { capPanel.classList.remove('show'); capTarget = null; };
$('cap-cancel').addEventListener('click', closeCap);
$('cap-reset').addEventListener('click', () => { if (capTarget) setCaption(capTarget, null); closeCap(); toast('已改回預設文字'); });
$('cap-save').addEventListener('click', () => { if (capTarget) setCaption(capTarget, capInput.value.trim()); closeCap(); toast('已儲存這張相框的文字'); });
capInput.addEventListener('keydown', e => { if (e.key === 'Enter') $('cap-save').click(); });

// ───────────── 調整照片（大小、位置）：側邊按鈕 → 點一張相框 → 拖曳移動、縮放 ─────────────
const cropPanel = $('crop-panel'), cropView = $('crop-view'), cropZoom = $('crop-zoom');
const cropG = cropView.getContext('2d');
let ed = null;   // { rec, tex, img, crop, before }
function cropRedraw() {
  if (!ed) return;
  ed.crop = Photos.clampCrop(ed.crop, ed.img.width, ed.img.height);
  cropZoom.value = ed.crop.zoom;
  Photos.drawCrop(cropG, ed.img, ed.crop, cropView.width);
  // 相框同步預覽
  Photos.drawCrop(ed.rec.canvas.getContext('2d'), ed.img, ed.crop, ed.rec.canvas.width);
  ed.tex.needsUpdate = true;
}
async function openCropEditor(f) {
  setPickMode(null);
  if (!photoRecs.length) { toast('請先用右側的上傳按鈕加入照片'); return; }
  const k = f.index % photoRecs.length;
  const rec = photoRecs[k];
  let img;
  try { img = await createImageBitmap(rec.orig); } catch (e) { console.warn(e); toast('這張照片無法讀取'); return; }
  closeCrop(true);
  ed = { rec, tex: photoTextures[k], img, crop: { ...rec.crop }, before: { ...rec.crop } };
  cropPanel.classList.add('show');
  cropRedraw();
}
function closeCrop(revert) {
  if (!ed) return;
  if (revert) { ed.crop = ed.before; cropRedraw(); }
  ed.img.close?.();
  ed = null;
  cropPanel.classList.remove('show');
}
cropBtn.addEventListener('click', () => {
  if (pickMode === 'crop') { setPickMode(null); toastEl.classList.remove('show'); return; }
  if (!photoRecs.length) { toast('請先用右側的上傳按鈕加入照片'); return; }
  if (focused) { openCropEditor(focused); return; }
  setPickMode('crop');
  toast('點一張照片來調整大小和位置（再按一次按鈕或 Esc 取消）', 6000);
});
// 拖曳移動；兩指縮放
const cropPtrs = new Map();
let pinch0 = null;
cropView.addEventListener('pointerdown', e => {
  if (!ed) return;
  cropView.setPointerCapture(e.pointerId);
  cropPtrs.set(e.pointerId, [e.clientX, e.clientY]);
  cropView.classList.add('drag');
  if (cropPtrs.size === 2) { const [a, b] = [...cropPtrs.values()]; pinch0 = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), zoom: ed.crop.zoom }; }
});
cropView.addEventListener('pointermove', e => {
  if (!ed || !cropPtrs.has(e.pointerId)) return;
  const prev = cropPtrs.get(e.pointerId);
  cropPtrs.set(e.pointerId, [e.clientX, e.clientY]);
  if (cropPtrs.size >= 2 && pinch0) {
    const [a, b] = [...cropPtrs.values()];
    ed.crop.zoom = pinch0.zoom * Math.hypot(a[0] - b[0], a[1] - b[1]) / Math.max(pinch0.d, 1);
  } else {
    // 往右拖 → 照片往右移（看到原圖更左邊的部分）
    const W = ed.img.width, H = ed.img.height;
    const S = Math.min(W, H) / ed.crop.zoom;             // 顯示範圍（原圖像素）
    const k = S / cropView.clientWidth;                   // 每個螢幕像素 = 原圖幾個像素
    ed.crop.cx -= (e.clientX - prev[0]) * k / W;
    ed.crop.cy -= (e.clientY - prev[1]) * k / H;
  }
  cropRedraw();
});
const cropUp = e => {
  cropPtrs.delete(e.pointerId);
  if (cropPtrs.size < 2) pinch0 = null;
  if (!cropPtrs.size) cropView.classList.remove('drag');
};
cropView.addEventListener('pointerup', cropUp);
cropView.addEventListener('pointercancel', cropUp);
cropView.addEventListener('wheel', e => {
  if (!ed) return;
  e.preventDefault();
  ed.crop.zoom *= Math.exp(-e.deltaY * 0.0015);
  cropRedraw();
}, { passive: false });
cropZoom.addEventListener('input', () => { if (ed) { ed.crop.zoom = +cropZoom.value; cropRedraw(); } });
$('crop-in').addEventListener('click', () => { if (ed) { ed.crop.zoom *= 1.15; cropRedraw(); } });
$('crop-out').addEventListener('click', () => { if (ed) { ed.crop.zoom /= 1.15; cropRedraw(); } });
$('crop-reset').addEventListener('click', () => { if (ed) { ed.crop = { ...Photos.DEFAULT_CROP }; cropRedraw(); } });
$('crop-cancel').addEventListener('click', () => closeCrop(true));
$('crop-save').addEventListener('click', async () => {
  if (!ed) return;
  const { rec, crop } = ed;
  rec.crop = { ...crop };
  try { await Photos.updatePhotoCrop(rec, rec.crop); toast('已儲存照片的大小和位置'); scheduleSync(); }
  catch (e) { console.warn(e); toast('儲存失敗'); }
  closeCrop(false);
});
cropPanel.addEventListener('pointerdown', e => { if (e.target === cropPanel) closeCrop(true); });

// 點擊相框放大（散開時）
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let downXY = null;
canvas.addEventListener('pointerdown', e => { downXY = [e.clientX, e.clientY]; });
canvas.addEventListener('pointerup', e => {
  if (!downXY || Math.hypot(e.clientX - downXY[0], e.clientY - downXY[1]) > 6) return;
  if (morph < 0.5 && !pickMode) return;
  ndc.set(e.clientX / innerWidth * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hit = raycaster.intersectObjects(frames.filter(f => f.group.visible).map(f => f.group), true)[0];
  let f = hit?.object.userData.frame || null;
  if (pickMode && !f) {
    // 樹上的相框小又在轉：沒點準時，選離手指 40px 內最近的一張
    let bd = 40;
    for (const g of frames) {
      if (!g.group.visible) continue;
      g.group.getWorldPosition(_proj).project(camera);
      if (_proj.z > 1) continue;
      const d = Math.hypot((_proj.x + 1) / 2 * innerWidth - e.clientX, (1 - _proj.y) / 2 * innerHeight - e.clientY);
      if (d < bd) { bd = d; f = g; }
    }
  }
  if (pickMode) {
    if (f) {
      if (morph >= 0.5) focused = f;
      if (pickMode === 'caption') openCaptionEditor(f); else openCropEditor(f);
      toastEl.classList.remove('show');
    }
    return;
  }
  toggleFocus(f);
});

// 選離螢幕某點最近的相框
const _proj = new THREE.Vector3();
function nearestFrame(sx, sy) {
  let best = null, bd = 1e9;
  for (const f of frames) {
    _proj.copy(f.group.position).project(camera);
    if (_proj.z > 1) continue;
    const d = Math.hypot((_proj.x + 1) / 2 - sx, (1 - _proj.y) / 2 - sy);
    if (d < bd) { bd = d; best = f; }
  }
  return bd < 0.35 ? best : null;
}

// ───────────────────────── UI：工具列、提示、設定 ─────────────────────────
const toastEl = $('toast');
let toastTimer = 0;
function toast(msg, ms = 3500) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
}

$('btn-mode').addEventListener('click', () => setOpen(!mode.open));
$('btn-replay').addEventListener('click', () => replay());
$('btn-full').addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen?.();
});

// 上傳照片
$('btn-photo').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', async e => {
  const files = [...e.target.files].filter(f => f.type.startsWith('image/'));
  e.target.value = '';
  if (!files.length) return;
  const room = Photos.MAX_PHOTOS - photoTextures.length;
  if (room <= 0) { toast(`最多 ${Photos.MAX_PHOTOS} 張，請先在「編輯」裡清除照片`); return; }
  toast('處理照片中…', 20000);
  const blobs = [];
  for (const f of files.slice(0, room)) {
    try { blobs.push(await Photos.fileToPhotoBlob(f)); } catch (err) { console.warn('無法讀取', f.name, err); }
  }
  await Photos.addPhotos(blobs);
  await loadPhotoTextures({ sync: true });
  toast(`已加入 ${blobs.length} 張照片${files.length > room ? `（超過上限，只加入前 ${room} 張）` : ''}`);
  setOpen(true);
});

// 編輯文字
const panel = $('panel');
$('btn-edit').addEventListener('click', () => {
  $('in-msg').value = SETTINGS.msg;
  $('in-to').value = SETTINGS.to;
  $('in-caption').value = SETTINGS.caption;
  panel.classList.add('show');
});
$('panel-close').addEventListener('click', () => panel.classList.remove('show'));
$('panel-save').addEventListener('click', () => {
  SETTINGS.msg = $('in-msg').value.trim();
  SETTINGS.to = $('in-to').value.trim();
  SETTINGS.caption = $('in-caption').value.trim();
  localStorage.setItem('xmas-settings', JSON.stringify(SETTINGS));
  applyGreeting();
  refreshBorder();
  panel.classList.remove('show');
  scheduleSync();
  toast('已儲存');
});
$('panel-clear').addEventListener('click', async () => {
  if (!confirm('確定要清除所有已上傳的照片嗎？（瀏覽器裡和專案資料夾 photos 裡的照片都會刪除）')) return;
  await Photos.clearPhotos();
  await loadPhotoTextures({ sync: true });
  toast('照片已清除');
});

// ───────────────────────── 鏡頭手勢 ─────────────────────────
const sensorBox = $('sensor');
const sensorState = $('sensor-state');
const cursorEl = $('cursor');
const GESTURE_LABEL = { none: '等待手勢', open: '張開 · 散開', fist: '握拳 · 聚合', pinch: '捏合 · 選照片' };
let sensor = null;
function setSensorLabel(text, cls = '') { sensorState.textContent = text; sensorState.className = cls; }
async function toggleCamera() {
  const btn = $('btn-cam');
  if (sensor?.running) {
    sensor.stop();
    sensorBox.classList.remove('show');
    btn.classList.remove('on');
    cursorEl.style.opacity = '0';
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) { toast('這個瀏覽器不支援鏡頭，請用 Chrome 或 Edge 開啟'); return; }
  sensorBox.classList.add('show');
  btn.classList.add('on');
  sensor ??= new HandSensor({
    video: $('sensor-video'),
    canvas: $('sensor-canvas'),
    onStatus: s => {
      if (s === 'starting') setSensorLabel('開啟鏡頭中…');
      else if (s === 'loading') setSensorLabel('載入手勢模型…');
      else if (s === 'ready') { setSensorLabel(GESTURE_LABEL.none); toast('張開手掌：散開　握拳：聚合　捏合手指：放大照片', 5000); }
    },
    onGesture: g => {
      setSensorLabel(GESTURE_LABEL[g] || g, g);
      if (g === 'open') setOpen(true);
      else if (g === 'fist') setOpen(false);
      else if (g === 'pinch' && mode.open) toggleFocus(nearestFrame(handPos.px, handPos.py) || focused);
    },
    onFrame: f => {
      handPos.present = f.present;
      if (!f.present) { cursorEl.style.opacity = '0'; return; }
      Object.assign(handPos, f);
      spinTarget = (f.x - 0.5) * 2.6;
      const pinching = f.gesture === 'pinch';
      cursorEl.style.opacity = '1';
      cursorEl.style.left = `${(pinching ? f.px : f.x) * innerWidth}px`;
      cursorEl.style.top = `${(pinching ? f.py : f.y) * innerHeight}px`;
      cursorEl.classList.toggle('pinch', pinching);
    },
  });
  try {
    await sensor.start();
  } catch (err) {
    console.warn(err);
    sensor.stop();
    sensorBox.classList.remove('show');
    btn.classList.remove('on');
    const denied = err?.name === 'NotAllowedError';
    toast(denied ? '鏡頭權限被拒絕：請在網址列左邊的鎖頭圖示允許鏡頭後再試' : `無法啟動手勢：${err?.message || err}`, 7000);
  }
}
const handPos = { present: false, x: 0.5, y: 0.5, px: 0.5, py: 0.5 };
$('btn-cam').addEventListener('click', toggleCamera);

addEventListener('keydown', e => {
  const panelOpen = !!document.querySelector('#panel.show, #cap-panel.show, #crop-panel.show');
  if (e.key === 'Escape' && panelOpen) { panel.classList.remove('show'); capPanel.classList.remove('show'); closeCrop(true); return; }
  if (panelOpen || e.target.closest?.('input, textarea')) return;
  if (e.code === 'Space') { e.preventDefault(); setOpen(!mode.open); }
  else if (e.key === 'Escape') { focused = null; panel.classList.remove('show'); capPanel.classList.remove('show'); closeCrop(true); setPickMode(null); }
});

loadPhotoTextures();
// 相框文字用手寫字體，字體載入後重畫一次


// ───────────────────────── timeline state ─────────────────────────
let T = 0;
let last = performance.now();
const state = { starLit: false, veilBurst: false };
function replay() {
  T = 0;
  localSparks.clear();
  worldSparks.clear();
  fwStreaks.clear();
  rockets.length = 0;
  fwSeq = 0;
  nextLaunch = TL.fireworks;
  state.starLit = false; state.veilBurst = false;
  orbHas.fill(false);
  treeGroup.rotation.y = 0;
  star.scale.setScalar(0.0001);
  topSpike.scale.setScalar(0.0001);
  l1.style.setProperty('--p', '-15%');
  l2.style.setProperty('--p', '-15%');
  setOpen(false);
  morph = 0;
  hintShown = false;
  if (!userMoved) placeCamera(0);
}
let hintShown = false;
addEventListener('keydown', e => { if (e.target.closest?.('input, textarea') || document.querySelector('#panel.show, #cap-panel.show, #crop-panel.show')) return; if (e.key === 'r' || e.key === 'R') replay(); });

function placeCamera(t) {
  const d = baseDist * (1.22 - 0.22 * easeInOutCubic(clamp(t / 11, 0, 1)));
  const elev = 0.02 + 0.03 * Math.sin(t * 0.15);
  const az = 0.05 * Math.sin(t * 0.1);
  camera.position.set(
    CAM_TARGET.x + Math.sin(az) * Math.cos(elev) * d,
    CAM_TARGET.y + Math.sin(elev) * d - 0.4,
    CAM_TARGET.z + Math.cos(az) * Math.cos(elev) * d,
  );
  camera.lookAt(CAM_TARGET);
}
replay();

const white = col('#fff8ec'), warm = col('#ffd9a0'), ember = col('#ffb060'), gold = goldCol;

function emitTrail(k, from, to, t, dense) {
  const dist = from.distanceTo(to);
  const steps = Math.min(60, Math.ceil(dist / 0.025));
  for (let s = 0; s < steps; s++) {
    const f = (s + 1) / steps;
    const x = from.x + (to.x - from.x) * f, y = from.y + (to.y - from.y) * f, z = from.z + (to.z - from.z) * f;
    const n = dense ? 2 : 1;
    for (let j = 0; j < n; j++) {
      localSparks.emit(x + rand(-0.03, 0.03), y + rand(-0.03, 0.03), z + rand(-0.03, 0.03),
        rand(-0.12, 0.12), rand(-0.12, 0.1), rand(-0.12, 0.12),
        Math.random() < 0.7 ? white : warm, t - (1 - f) * 0.016, rand(1.0, 2.2), rand(0.05, 0.1), 1.2, -0.15, 0.2, 1.3);
    }
  }
}

function update(t, dt) {
  U.uTime.value = t;

  // fade in from black
  renderer.toneMappingExposure = 0.15 + 0.85 * smooth(0, 1.8, t);

  treeGroup.rotation.y += dt * 0.07;

  // 聚合 / 散開
  morph += ((mode.open ? 1 : 0) - morph) * (1 - Math.exp(-dt * 1.7));
  U.uMorph.value = morph;
  spinGroup.rotation.y += (spinTarget - spinGroup.rotation.y) * (1 - Math.exp(-dt * 3));
  if (!hintShown && t > TL.text2 + TL.text2Dur + 1.5) { hintShown = true; if (!sensor?.running) toast('按空白鍵或右上角按鈕散開／聚合，也可以開鏡頭用手勢控制', 5000); }

  // three orbs: fly in, then spiral up
  for (let k = 0; k < 3; k++) {
    let visible = false;
    if (t >= TL.orbIn && t < TL.spiral) {
      orbIntroPos(k, (t - TL.orbIn) / (TL.spiral - TL.orbIn), tmpV); visible = true;
    } else if (t >= TL.spiral && t < TL.veil) {
      orbPath(k, clamp((t - TL.spiral) / TL.spiralDur, 0, 1), tmpV); visible = true;
    }
    orbAlpha[k] = visible ? smooth(TL.orbIn, TL.orbIn + 0.5, t) * (t > TL.spiral + TL.spiralDur ? 1 - smooth(TL.spiral + TL.spiralDur, TL.veil, t) : 1) : 0;
    if (visible) {
      orbPos.set([tmpV.x, tmpV.y, tmpV.z], k * 3);
      if (orbHas[k]) emitTrail(k, orbPrev[k], tmpV, t, t >= TL.spiral);
      orbPrev[k].copy(tmpV); orbHas[k] = true;
    } else orbHas[k] = false;
  }

  // orbs scatter into a veil of golden sparks at the top
  if (t >= TL.veil && !state.veilBurst) {
    state.veilBurst = true;
    const n = Math.round(2200 * Q);
    for (let i = 0; i < n; i++) {
      const a = rand(0, TAU), up = rand(-0.9, 0.35), sp = rand(1.2, 3.4);
      const h = Math.sqrt(1 - up * up);
      localSparks.emit(rand(-0.1, 0.1), H + rand(-0.1, 0.1), rand(-0.1, 0.1), Math.cos(a) * h * sp, up * sp, Math.sin(a) * h * sp,
        Math.random() < 0.6 ? gold : warm, t + rand(0, 0.08), rand(0.9, 1.7), rand(0.06, 0.12), 2.4, -1.2, 0.4, 1.4);
    }
  }
  if (t >= TL.veil && t <= TL.veil + TL.veilDur + 0.1) {
    const y0 = veilFront(t);
    const rate = (7500 * Q + 1500) / TL.veilDur;
    const r0 = R * (1 - y0 / H);
    const n = Math.round(rate * dt * (0.25 + 1.2 * r0 / R));
    for (let i = 0; i < n; i++) {
      const a = rand(0, TAU);
      const y = y0 + rand(-0.25, 0.2);
      const r = Math.max(0.05, R * (1 - y / H) * rand(0.85, 1.12));
      const out = rand(0.2, 0.7);
      localSparks.emit(Math.cos(a) * r, y, Math.sin(a) * r,
        Math.cos(a) * out - Math.sin(a) * 0.3, rand(-1.0, -0.2), Math.sin(a) * out + Math.cos(a) * 0.3,
        Math.random() < 0.7 ? gold : warm, t, rand(0.6, 1.5), rand(0.05, 0.1), 1.6, -1.4, 0.5, 1.5);
    }
  }

  // solo orb climbs with an ember tail and draws the ribbon
  const soloU = easeInOutCubic(clamp((t - TL.solo) / TL.soloDur, 0, 1));
  ribbonMat.uniforms.uProg.value = t < TL.solo ? -1 : soloU;
  ribbonMat.uniforms.uFade.value = smooth(TL.solo, TL.solo + 0.3, t) * (0.55 + 0.45 * (1 - smooth(TL.star, TL.star + 3, t))) * (1 - morph);
  if (t >= TL.solo && t < TL.solo + TL.soloDur) {
    ribbonPath(soloU, tmpV);
    orbAlpha[3] = 1;
    orbPos.set([tmpV.x, tmpV.y, tmpV.z], 9);
    if (orbHas[3]) {
      emitTrail(3, orbPrev[3], tmpV, t, false);
      const n = Math.round(10 * Q + 4);
      for (let i = 0; i < n; i++) {
        localSparks.emit(tmpV.x, tmpV.y, tmpV.z, rand(-0.5, 0.5), rand(-0.2, 0.5), rand(-0.5, 0.5),
          Math.random() < 0.5 ? ember : gold, t, rand(0.5, 1.3), rand(0.05, 0.1), 1.0, -2.6, 0.9, 1.6);
      }
    }
    orbPrev[3].copy(tmpV); orbHas[3] = true;
  } else { orbAlpha[3] = 0; orbHas[3] = false; }
  orbGeo.attributes.position.needsUpdate = true;
  orbGeo.attributes.aAlpha.needsUpdate = true;

  // star ignites + ring burst
  if (t >= TL.star && !state.starLit) {
    state.starLit = true;
    const n = Math.round(7000 * Q);
    for (let i = 0; i < n; i++) {
      const a = rand(0, TAU), sp = 15 * 1.1 * rand(0.8, 1.08);
      localSparks.emit(0, H + 0.4, 0, Math.cos(a) * sp, rand(-0.5, 0.5), Math.sin(a) * sp,
        Math.random() < 0.65 ? white : gold, t + rand(0, 0.05), rand(2.6, 4.2), rand(0.04, 0.08), 1.1, -0.12, 0.35, 1.2);
    }
    for (let i = 0; i < 500 * Q; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(rand(1, 4));
      localSparks.emit(0, H + 0.4, 0, v.x, v.y, v.z, white, t, rand(0.6, 1.4), rand(0.06, 0.12), 2.5, -0.8, 0.5, 1.6);
    }
  }
  if (state.starLit) {
    const s = t - TL.star;
    const pop = s < 0.35 ? easeOutCubic(s / 0.35) * 1.6 : 1.0 + 0.6 * Math.exp(-(s - 0.35) * 2.5);
    const shimmer = 1 + 0.05 * Math.sin(t * 3.1) + 0.03 * Math.sin(t * 7.3);
    star.scale.setScalar(3.2 * pop * shimmer);
    starMat.rotation = 0.04 * Math.sin(t * 0.7);
    topSpike.scale.setScalar(Math.min(1, s * 3));
  } else if (t > TL.veil) {
    // faint glow at the top before ignition
    star.scale.setScalar(0.6 + 0.2 * Math.sin(t * 6));
  }

  // tree light on the snow
  const litAmt = smooth(TL.veil, TL.veil + TL.veilDur, t);
  treeLight.intensity = 4 * litAmt + 2 * smooth(TL.star, TL.star + 1, t);
  glowMat.uniforms.uAmt.value = 0.25 * smooth(TL.spiral, TL.veil, t) + 0.75 * litAmt;

  // aurora + snow thickens
  const aur = smooth(TL.aurora, TL.aurora + 3.5, t);
  auroraMat.uniforms.uAmt.value = aur;
  skyMat.uniforms.uAurora.value = aur;
  glowMat.uniforms.uAur.value = aur * 0.7;
  snowMat.uniforms.uAmt.value = 0.22 + 0.78 * smooth(TL.aurora, TL.aurora + 4, t);

  // fireworks on the beat (158 bpm)
  if (t >= nextLaunch) {
    launchRocket(t);
    if (Math.random() < 0.3) launchRocket(t);
    const beat = 60 / 158;
    nextLaunch = t + beat * (Math.random() < 0.5 ? 2 : 3);
  }
  for (let i = rockets.length - 1; i >= 0; i--) {
    const r = rockets[i];
    const tt = t - r.t0;
    if (tt >= r.tb) { burst(rocketPos(r, r.tb, _fa), r.type, r.t0 + r.tb); rockets.splice(i, 1); continue; }
    // 上升時掉下一點點火花
    if (Math.random() < 0.6) {
      rocketPos(r, tt, _fb);
      worldSparks.emit(_fb.x, _fb.y, _fb.z, rand(-0.3, 0.3), rand(-1.2, -0.3), rand(-0.3, 0.3), warm, t, rand(0.3, 0.6), 0.14, 1.5, -2, 0.6, 0.9);
    }
  }

  // handwritten greeting
  const p1 = writeProgress(l1, TL.text1, TL.text1Dur, t);
  const p2 = writeProgress(l2, TL.text2, TL.text2Dur, t);
  const active = (p1 > 0 && p1 < 1 && SETTINGS.msg) ? l1 : (p2 > 0 && p2 < 1 && SETTINGS.to) ? l2 : null;
  if (active) {
    const rect = active.getBoundingClientRect();
    const p = active === l1 ? p1 : p2;
    pen.style.opacity = '1';
    pen.style.left = `${rect.left + rect.width * (-0.12 + p * 1.24 + 0.045)}px`;
    pen.style.top = `${rect.top + rect.height * (0.55 + 0.12 * Math.sin(t * 22))}px`;
  } else pen.style.opacity = '0';

  localSparks.flush();
  worldSparks.flush();
  fwStreaks.flush();

  updateFrames(t, dt);
  if (!userMoved) placeCamera(t);
}

// 自動調整畫質，目標維持順暢：
// · 開場前幾秒（載入照片、字型、編譯著色器）和切換分頁、改視窗大小後的一小段時間不判斷，避免誤判
// · 平均每格超過 22ms（約 45fps 以下）才降解析度，一次 0.25；一般情況最低 1 倍，非常慢才到 0.75
// · 之後一直很順就慢慢調回來，但不會回到曾經卡過的那一級
let perfAcc = 0, perfN = 0, perfS = [], goodStreak = 0, dprCeil = DPR_MAX + 0.01, adaptHoldUntil = performance.now() + 12000;   // 開場動畫（同時在載入）結束前不判斷
let adaptOn = true;
function holdAdapt(ms) { adaptHoldUntil = Math.max(adaptHoldUntil, performance.now() + ms); perfAcc = 0; perfN = 0; perfS = []; }
document.addEventListener('visibilitychange', () => holdAdapt(2500));
addEventListener('resize', () => holdAdapt(2000));
function adaptQuality(frameMs) {
  if (!adaptOn || document.hidden || frameMs > 250 || performance.now() < adaptHoldUntil) return;
  perfAcc += frameMs; perfN++; perfS.push(frameMs);
  if (perfAcc < 1500) return;
  // 用中位數：偶爾一兩格的停頓（載入、編譯）不會被當成「電腦太慢」
  perfS.sort((a, b) => a - b);
  const avg = perfS[perfS.length >> 1];
  perfAcc = 0; perfN = 0; perfS = [];
  if (avg > 22) {
    goodStreak = 0;
    const floor = Math.min(DPR, avg > 40 ? 0.75 : 1);
    if (curDpr > floor) {
      dprCeil = Math.min(dprCeil, curDpr);
      curDpr = Math.max(floor, curDpr - 0.25);
      onResize();
      holdAdapt(1500);
    }
  } else if (avg < 13 && ++goodStreak >= 3) {
    goodStreak = 0;
    const next = Math.min(DPR_MAX, curDpr + 0.25);
    if (next > curDpr && next < dprCeil) { curDpr = next; onResize(); holdAdapt(1500); }
  }
}

// 高更新率螢幕（120Hz 以上）跟不上每一格時，改成穩定的每秒 60 格（隔一格畫一次）：
// 70～90fps 在 120Hz 螢幕上節奏忽快忽慢，看起來反而比穩定 60fps 卡
let lastRaf = performance.now(), rafN = 0, halfRate = false;
let vsyncS = [], frameS = [], vsyncMs = 16.7;
function pacing(now) {
  const raw = now - lastRaf; lastRaf = now;
  if (document.hidden || raw > 250 || texQueue.length || performance.now() < adaptHoldUntil) { vsyncS = []; frameS = []; return; }
  vsyncS.push(raw);
  if (!halfRate) frameS.push(raw);
  if (vsyncS.length < 120) return;
  vsyncS.sort((a, b) => a - b); frameS.sort((a, b) => a - b);
  vsyncMs = Math.min(vsyncMs, vsyncS[Math.floor(vsyncS.length * 0.1)]);
  const meanFrame = frameS.reduce((x, y) => x + y, 0) / (frameS.length || 1);
  if (!halfRate && vsyncMs < 11 && meanFrame > vsyncMs * 1.25) halfRate = true;
  vsyncS = []; frameS = [];
}
function frame(now) {
  pacing(now);
  if (halfRate && (++rafN & 1) && now - last < vsyncMs * 1.5) { requestAnimationFrame(frame); return; }
  if (texQueue.length) renderer.initTexture(texQueue.shift());
  else adaptQuality(now - last);
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  T += dt;
  update(T, dt);
  controls.update();
  composer.render();
  requestAnimationFrame(frame);
}
warmUp();
requestAnimationFrame(frame);

// exposed for later (gesture / photo features) and debugging
window.__xmas = { scene, camera, renderer, composer, controls, treeGroup, TL, replay, setTime: t => { T = t; rockets.length = 0; nextLaunch = Math.max(TL.fireworks, t); fwStreaks.clear(); }, get time() { return T; }, get dpr() { return curDpr; }, get halfRate() { return halfRate; }, texBias: TEX_BIAS, capU: CAP_U, focus: i => { focused = frames[i] || null; },
  setQuality: d => { adaptOn = false; curDpr = d; onResize(); } };
