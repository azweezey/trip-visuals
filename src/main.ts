import * as THREE from 'three';
import { AudioEngine, smooth, type Bands } from './audio';
import { SKIN_VERT, SKIN_FRAG, DOME_VERT, DOME_FRAG, TRAIL_VERT, TRAIL_FRAG, CAM_VERT, CAM_FRAG } from './shaders';

// ---------- audio ----------
const audio = new AudioEngine();

// ---------- settings ----------
type FxKey = 'breathe' | 'color' | 'trails' | 'kaleido';
const settings = {
  intensity: 0.25,
  fx: { breathe: true, color: true, trails: true, kaleido: true } as Record<FxKey, boolean>,
  calm: false,
};
let calmFade = 1; // 1 = full effects, 0 = plain passthrough
let accepted = false;

// ---------- renderer / scene ----------
const container = document.getElementById('app')!;
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setClearColor(0x000000, 0);
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1a1a1f); // desktop preview only; cleared to transparent in AR
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 60);
camera.position.set(0, 1.6, 0);
scene.add(camera);

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ---------- shared uniforms ----------
const U = {
  uTime: { value: 0 },
  uHue: { value: 0 },
  uIntensity: { value: 0.25 },
  uBreathe: { value: 0.25 },
  uColorOn: { value: 1 },
  uKaleidoOn: { value: 1 },
  uBass: { value: 0 },
  uMid: { value: 0 },
  uHigh: { value: 0 },
};
const skinMat = (edgeFade: number) => new THREE.ShaderMaterial({
  vertexShader: SKIN_VERT, fragmentShader: SKIN_FRAG,
  uniforms: { ...THREE.UniformsUtils.clone(U), uEdgeFade: { value: edgeFade } },
  transparent: true, depthWrite: false, side: THREE.DoubleSide,
  blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
});
const planeMat = skinMat(1);
const meshMat = skinMat(0);

// fallback dome
const domeMat = new THREE.ShaderMaterial({
  vertexShader: DOME_VERT, fragmentShader: DOME_FRAG, uniforms: THREE.UniformsUtils.clone(U),
  transparent: true, depthWrite: false, side: THREE.BackSide,
  blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
});
const dome = new THREE.Mesh(new THREE.SphereGeometry(12, 32, 20), domeMat);
dome.position.y = 1.5;
dome.frustumCulled = false;
scene.add(dome);

// ---------- surfaces: planes + room mesh ----------
interface Surface { obj: THREE.Mesh; lastChanged: number; }
const planes = new Map<XRPlane, Surface>();
const meshes = new Map<XRMesh, Surface>();
let surfaceMode: 'planes' | 'mesh' | 'dome' = 'dome';
const _m = new THREE.Matrix4();

function planeGeometry(plane: XRPlane): THREE.BufferGeometry {
  // polygon is in plane space, on XZ with +Y as the normal. Build a subdivided grid over its bounds
  // and keep only triangles inside the polygon, so vertices can ripple.
  const poly = plane.polygon;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of poly) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z); }
  const w = Math.max(maxX - minX, 0.05), h = Math.max(maxZ - minZ, 0.05);
  const nx = Math.min(24, Math.max(2, Math.round(w / 0.15))), nz = Math.min(24, Math.max(2, Math.round(h / 0.15)));
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
    pos.push(minX + (w * i) / nx, 0.012, minZ + (h * j) / nz);
    uv.push(i / nx, j / nz);
  }
  const inside = (x: number, z: number) => {
    let c = false;
    for (let i = 0, k = poly.length - 1; i < poly.length; k = i++) {
      const a = poly[i], b = poly[k];
      if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) c = !c;
    }
    return c;
  };
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1;
    const cx = minX + (w * (i + 0.5)) / nx, cz = minZ + (h * (j + 0.5)) / nz;
    if (!inside(cx, cz)) continue;
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function syncPlanes(frame: XRFrame, ref: XRReferenceSpace) {
  const det = frame.detectedPlanes;
  if (!det) return;
  for (const [p, s] of planes) if (!det.has(p)) { scene.remove(s.obj); s.obj.geometry.dispose(); planes.delete(p); }
  for (const p of det) {
    let s = planes.get(p);
    if (!s || s.lastChanged !== p.lastChangedTime) {
      if (s) { scene.remove(s.obj); s.obj.geometry.dispose(); }
      const obj = new THREE.Mesh(planeGeometry(p), planeMat);
      obj.matrixAutoUpdate = false;
      obj.renderOrder = 2;
      scene.add(obj);
      s = { obj, lastChanged: p.lastChangedTime };
      planes.set(p, s);
    }
    const pose = frame.getPose(p.planeSpace, ref);
    if (pose) { s.obj.matrix.fromArray(pose.transform.matrix); s.obj.matrixWorldNeedsUpdate = true; }
  }
}

function syncMeshes(frame: XRFrame, ref: XRReferenceSpace) {
  const det = frame.detectedMeshes;
  if (!det) return;
  for (const [m, s] of meshes) if (!det.has(m)) { scene.remove(s.obj); s.obj.geometry.dispose(); meshes.delete(m); }
  for (const m of det) {
    let s = meshes.get(m);
    if (!s || s.lastChanged !== m.lastChangedTime) {
      if (s) { scene.remove(s.obj); s.obj.geometry.dispose(); }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(m.vertices, 3));
      g.setIndex(new THREE.BufferAttribute(m.indices, 1));
      g.computeVertexNormals();
      const obj = new THREE.Mesh(g, meshMat);
      obj.matrixAutoUpdate = false;
      obj.renderOrder = 1;
      scene.add(obj);
      s = { obj, lastChanged: m.lastChangedTime };
      meshes.set(m, s);
    }
    const pose = frame.getPose(m.meshSpace, ref);
    if (pose) { _m.fromArray(pose.transform.matrix); s.obj.matrix.copy(_m); s.obj.matrixWorldNeedsUpdate = true; }
  }
}

// ---------- light trails ----------
const TRAIL_N = 28;
class Trail {
  mesh: THREE.Mesh;
  pts: THREE.Vector3[] = [];
  pos: Float32Array;
  constructor() {
    const g = new THREE.BufferGeometry();
    this.pos = new Float32Array(TRAIL_N * 2 * 3);
    const age = new Float32Array(TRAIL_N * 2), side = new Float32Array(TRAIL_N * 2);
    const idx: number[] = [];
    for (let i = 0; i < TRAIL_N; i++) {
      age[i * 2] = age[i * 2 + 1] = i / (TRAIL_N - 1);
      side[i * 2] = -1; side[i * 2 + 1] = 1;
      if (i < TRAIL_N - 1) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    }
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('aAge', new THREE.BufferAttribute(age, 1));
    g.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
    g.setIndex(idx);
    this.mesh = new THREE.Mesh(g, trailMat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }
  push(p: THREE.Vector3) {
    if (this.pts.length === 0 || this.pts[0].distanceToSquared(p) > 0.00002) this.pts.unshift(p.clone());
    if (this.pts.length > TRAIL_N) this.pts.length = TRAIL_N;
    this.rebuild();
  }
  rebuild() {
    const n = this.pts.length;
    this.mesh.visible = n > 2;
    if (n < 3) return;
    const camPos = new THREE.Vector3();
    xrCam().getWorldPosition(camPos);
    const dir = new THREE.Vector3(), view = new THREE.Vector3(), sideV = new THREE.Vector3();
    for (let i = 0; i < TRAIL_N; i++) {
      const p = this.pts[Math.min(i, n - 1)];
      const q = this.pts[Math.min(i + 1, n - 1)];
      dir.subVectors(p, q);
      if (dir.lengthSq() < 1e-8) dir.set(0, 1, 0);
      view.subVectors(camPos, p);
      sideV.crossVectors(dir, view).normalize();
      const w = 0.012 * (1 - i / TRAIL_N) + 0.002;
      this.pos.set([p.x - sideV.x * w, p.y - sideV.y * w, p.z - sideV.z * w], i * 6);
      this.pos.set([p.x + sideV.x * w, p.y + sideV.y * w, p.z + sideV.z * w], i * 6 + 3);
    }
    this.mesh.geometry.attributes.position.needsUpdate = true;
  }
}
const trailMat = new THREE.ShaderMaterial({
  vertexShader: TRAIL_VERT, fragmentShader: TRAIL_FRAG,
  uniforms: { uHue: U.uHue, uIntensity: U.uIntensity, uColorOn: U.uColorOn, uHigh: U.uHigh },
  transparent: true, depthWrite: false, side: THREE.DoubleSide,
  blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
});

function xrCam(): THREE.Camera { return renderer.xr.isPresenting ? renderer.xr.getCamera() : camera; }

// controllers + hands
const controllers: THREE.XRTargetRaySpace[] = [];
const grips: THREE.XRGripSpace[] = [];
const hands: THREE.XRHandSpace[] = [];
const trails: Trail[] = [];
const rays: THREE.Line[] = [];
for (let i = 0; i < 2; i++) {
  const c = renderer.xr.getController(i);
  const g = renderer.xr.getControllerGrip(i);
  const h = renderer.xr.getHand(i);
  scene.add(c, g, h);
  controllers.push(c); grips.push(g); hands.push(h);
  trails.push(new Trail(), new Trail()); // grip/controller trail, hand trail
  const ray = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -3)]),
    new THREE.LineBasicMaterial({ color: 0xd9c6ff, transparent: true, opacity: 0.5 }),
  );
  c.add(ray); rays.push(ray);
  c.addEventListener('selectstart', () => onSelect(c));
  h.addEventListener('selectstart', () => onSelect(h, true));
  // simple visible controller tip / hand marker so trails have a source you can see
  const tip = new THREE.Mesh(new THREE.SphereGeometry(0.012, 10, 8), new THREE.MeshBasicMaterial({ color: 0xe8dcff }));
  g.add(tip);
}

// ---------- control panel (canvas texture) ----------
const PW = 768, PH = 660;
const panelCanvas = document.createElement('canvas');
panelCanvas.width = PW; panelCanvas.height = PH;
const pctx = panelCanvas.getContext('2d')!;
const panelTex = new THREE.CanvasTexture(panelCanvas);
panelTex.colorSpace = THREE.SRGBColorSpace;
const PANEL_W = 0.44, PANEL_H = PANEL_W * PH / PW;
const panel = new THREE.Mesh(new THREE.PlaneGeometry(PANEL_W, PANEL_H), new THREE.MeshBasicMaterial({ map: panelTex, transparent: true }));
panel.renderOrder = 10;
scene.add(panel);
const panelAnchor = new THREE.Group(); // floating-low-in-front anchor, follows head slowly
scene.add(panelAnchor);
let panelOnWrist = false;
let wristToggle = false; // user can switch placement
const cursor = new THREE.Mesh(new THREE.RingGeometry(0.006, 0.01, 20), new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false }));
cursor.renderOrder = 11;
cursor.visible = false;
panel.add(cursor);

interface PButton { id: string; x: number; y: number; w: number; h: number; label: () => string; kind: 'calm' | 'toggle' | 'btn'; on?: () => boolean; act: () => void; }
const buttons: PButton[] = [
  { id: 'calm', x: 24, y: 72, w: 720, h: 88, label: () => (settings.calm ? 'CALM (on) · tap to resume' : 'CALM'), kind: 'calm', act: () => setCalm(!settings.calm) },
  { id: 'minus', x: 24, y: 172, w: 110, h: 76, label: () => '−', kind: 'btn', act: () => setIntensity(settings.intensity - 0.1) },
  { id: 'slider', x: 146, y: 172, w: 476, h: 76, label: () => '', kind: 'btn', act: () => {} },
  { id: 'plus', x: 634, y: 172, w: 110, h: 76, label: () => '+', kind: 'btn', act: () => setIntensity(settings.intensity + 0.1) },
  { id: 'playlist', x: 24, y: 260, w: 238, h: 76, label: () => 'Mesa Nights', kind: 'toggle', on: () => audio.kind === 'playlist', act: () => { void audio.selectPlaylist(); } },
  { id: 'mic', x: 272, y: 260, w: 120, h: 76, label: () => 'mic', kind: 'toggle', on: () => audio.kind === 'mic', act: () => { void startMic(); } },
  { id: 'file', x: 402, y: 260, w: 150, h: 76, label: () => (audio.kind === 'file' ? (audio.playing ? 'pause file' : 'play file') : 'file'), kind: 'toggle', on: () => audio.kind === 'file', act: () => { if (audio.kind === 'file') { audio.togglePlay(); } else { setStatus('pick a song on the 2D page before entering'); } syncUi(); } },
  { id: 'place', x: 562, y: 260, w: 182, h: 76, label: () => (wristToggle ? 'panel: wrist' : 'panel: front'), kind: 'btn', act: () => { wristToggle = !wristToggle; } },
  { id: 'prev', x: 24, y: 440, w: 226, h: 100, label: () => '← previous', kind: 'btn', act: () => { void audio.stepPlaylist(-1); } },
  { id: 'listPlay', x: 262, y: 440, w: 244, h: 100, label: () => (audio.kind === 'playlist' && audio.playing ? '❚❚ pause' : '▶ play'), kind: 'btn', act: () => { void audio.togglePlaylist(); } },
  { id: 'next', x: 518, y: 440, w: 226, h: 100, label: () => 'next →', kind: 'btn', act: () => { void audio.stepPlaylist(1); } },
  { id: 'breathe', x: 24, y: 554, w: 172, h: 84, label: () => 'breathe', kind: 'toggle', on: () => settings.fx.breathe, act: () => toggleFx('breathe') },
  { id: 'color', x: 206, y: 554, w: 172, h: 84, label: () => 'color', kind: 'toggle', on: () => settings.fx.color, act: () => toggleFx('color') },
  { id: 'trails', x: 388, y: 554, w: 172, h: 84, label: () => 'trails', kind: 'toggle', on: () => settings.fx.trails, act: () => toggleFx('trails') },
  { id: 'kaleido', x: 570, y: 554, w: 174, h: 84, label: () => 'kaleido', kind: 'toggle', on: () => settings.fx.kaleido, act: () => toggleFx('kaleido') },
];

function rr(x: number, y: number, w: number, h: number, r: number) {
  pctx.beginPath();
  pctx.moveTo(x + r, y); pctx.arcTo(x + w, y, x + w, y + h, r); pctx.arcTo(x + w, y + h, x, y + h, r);
  pctx.arcTo(x, y + h, x, y, r); pctx.arcTo(x, y, x + w, y, r); pctx.closePath();
}
function trackCounter(): string {
  if (!audio.tracks.length) return 'Mesa Nights playlist';
  return 'Mesa Nights · ' + (audio.trackIndex + 1) + ' / ' + audio.tracks.length;
}
function trackTitle(): string {
  if (audio.currentTrack) return audio.currentTrack.title;
  return audio.playlistError ? 'playlist unavailable' : 'loading playlist…';
}

let hoverId = '';
function drawPanel() {
  const c = pctx;
  c.clearRect(0, 0, PW, PH);
  rr(4, 4, PW - 8, PH - 8, 28); c.fillStyle = 'rgba(18, 12, 34, 0.92)'; c.fill();
  c.lineWidth = 5; c.strokeStyle = '#8d74e6'; c.stroke();
  c.fillStyle = '#ffffff'; c.font = 'bold 40px system-ui, sans-serif'; c.textBaseline = 'middle'; c.textAlign = 'left';
  c.fillText('trip visuals', 28, 46);
  c.font = '24px system-ui, sans-serif'; c.fillStyle = '#cdbef7'; c.textAlign = 'right';
  c.fillText(surfaceMode === 'dome' ? 'dome mode' : surfaceMode + ' mode', PW - 28, 46);
  for (const b of buttons) {
    const hov = hoverId === b.id;
    if (b.id === 'slider') {
      // intensity bar
      rr(b.x, b.y + 20, b.w, 36, 18); c.fillStyle = '#2a1f4a'; c.fill();
      rr(b.x, b.y + 20, Math.max(36, b.w * settings.intensity), 36, 18); c.fillStyle = '#b77bff'; c.fill();
      c.fillStyle = '#ffffff'; c.font = 'bold 26px system-ui, sans-serif'; c.textAlign = 'center';
      c.fillText('intensity ' + Math.round(settings.intensity * 100) + '%', b.x + b.w / 2, b.y + 38);
      continue;
    }
    const on = b.on ? b.on() : false;
    rr(b.x, b.y, b.w, b.h, 18);
    c.fillStyle = b.kind === 'calm' ? (settings.calm ? '#1d9a80' : '#0f6b5a') : (on || b.id === 'listPlay') ? '#4a2f8f' : '#261a45';
    c.fill();
    c.lineWidth = hov ? 6 : 3; c.strokeStyle = b.kind === 'calm' ? '#7dffd8' : hov ? '#ffffff' : '#8d74e6'; c.stroke();
    c.fillStyle = '#ffffff';
    c.font = b.kind === 'calm' ? 'bold 52px system-ui, sans-serif' : 'bold 30px system-ui, sans-serif';
    c.textAlign = 'center';
    const text = b.label() + (b.kind === 'toggle' && on ? ' ✓' : '');
    let size = b.kind === 'calm' ? 52 : 30;
    while (size > 18 && c.measureText(text).width > b.w - 20) { size--; c.font = 'bold ' + size + 'px system-ui, sans-serif'; }
    c.fillText(text, b.x + b.w / 2, b.y + b.h / 2 + 2);
  }
  // The song title has its own row, separate from every button.
  rr(24, 348, 720, 80, 16); c.fillStyle = '#0f0a1d'; c.fill();
  c.fillStyle = '#cdbef7'; c.font = '20px system-ui, sans-serif'; c.textAlign = 'center';
  c.fillText(trackCounter(), PW / 2, 363);
  c.fillStyle = '#ffffff';
  const title = trackTitle();
  let titleSize = 32;
  c.font = 'bold ' + titleSize + 'px system-ui, sans-serif';
  while (titleSize > 18 && c.measureText(title).width > 688) { titleSize--; c.font = 'bold ' + titleSize + 'px system-ui, sans-serif'; }
  c.fillText(title, PW / 2, 401);
  // status line under title, right side already used; small audio status at left under title
  c.fillStyle = '#cdbef7'; c.font = '22px system-ui, sans-serif'; c.textAlign = 'left';
  panelTex.needsUpdate = true;
}
drawPanel();

const _ray = new THREE.Raycaster();
const _mat = new THREE.Matrix4();
function panelHit(src: THREE.Object3D): { u: number; v: number } | null {
  src.updateMatrixWorld();
  _mat.identity().extractRotation(src.matrixWorld);
  _ray.ray.origin.setFromMatrixPosition(src.matrixWorld);
  _ray.ray.direction.set(0, 0, -1).applyMatrix4(_mat);
  panel.updateMatrixWorld();
  const hit = _ray.intersectObject(panel, false)[0];
  return hit?.uv ? { u: hit.uv.x, v: hit.uv.y } : null;
}
function buttonAt(u: number, v: number): PButton | undefined {
  const x = u * PW, y = (1 - v) * PH;
  return buttons.find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
}
function onSelect(src: THREE.Object3D, isHand = false) {
  if (!renderer.xr.isPresenting) return;
  let hit = panelHit(src);
  if (!hit && isHand) {
    // pinch: also allow touching the panel directly with the fingertip
    const tip = (src as THREE.XRHandSpace).joints?.['index-finger-tip'];
    if (tip) {
      const p = new THREE.Vector3().setFromMatrixPosition(tip.matrixWorld);
      const local = panel.worldToLocal(p.clone());
      if (Math.abs(local.z) < 0.06 && Math.abs(local.x) < PANEL_W / 2 && Math.abs(local.y) < PANEL_H / 2)
        hit = { u: local.x / PANEL_W + 0.5, v: local.y / PANEL_H + 0.5 };
    }
  }
  if (!hit) return;
  const b = buttonAt(hit.u, hit.v);
  if (!b) return;
  if (b.id === 'slider') setIntensity(Math.min(1, Math.max(0, (hit.u * PW - b.x) / b.w)));
  else b.act();
  drawPanel();
}

// ---------- camera warp (layer b, optional) ----------
const cam = {
  state: 'off' as 'off' | 'starting' | 'on' | 'denied' | 'unsupported',
  stream: null as MediaStream | null,
  video: null as HTMLVideoElement | null,
  quad: null as THREE.Mesh | null,
  rtA: null as THREE.WebGLRenderTarget | null,
  rtB: null as THREE.WebGLRenderTarget | null,
  mat: null as THREE.ShaderMaterial | null,
  copyScene: new THREE.Scene(),
  copyCam: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1),
};
async function startCamera(): Promise<boolean> {
  if (!navigator.mediaDevices?.getUserMedia) { cam.state = 'unsupported'; setCamStatus('camera not supported here · using surface overlays'); return false; }
  cam.state = 'starting'; setCamStatus('asking for camera permission…');
  try {
    // Quest 3/3S passthrough cameras show up as environment-facing cameras in recent Quest Browser versions.
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 960 } } }); }
    catch { stream = await navigator.mediaDevices.getUserMedia({ video: true }); }
    const video = document.createElement('video');
    video.muted = true; video.playsInline = true; video.srcObject = stream;
    await video.play();
    cam.stream = stream; cam.video = video;
    const tex = new THREE.VideoTexture(video);
    tex.colorSpace = THREE.SRGBColorSpace;
    cam.rtA = new THREE.WebGLRenderTarget(640, 480);
    cam.rtB = new THREE.WebGLRenderTarget(640, 480);
    cam.mat = new THREE.ShaderMaterial({
      vertexShader: CAM_VERT, fragmentShader: CAM_FRAG,
      uniforms: { uVideo: { value: tex }, uPrev: { value: cam.rtA.texture }, uTime: U.uTime, uHue: U.uHue, uIntensity: U.uIntensity,
        uBreathe: U.uBreathe, uColorOn: U.uColorOn, uTrailsOn: { value: 1 }, uBass: U.uBass, uAspect: { value: 1 } },
      depthTest: false, depthWrite: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), cam.mat);
    quad.frustumCulled = false;
    quad.renderOrder = -10;
    camera.add(quad);
    cam.quad = quad;
    const copy = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ map: null, depthTest: false }));
    cam.copyScene.add(copy);
    cam.state = 'on';
    setCamStatus('camera warp on');
    return true;
  } catch (e) {
    cam.state = 'denied';
    setCamStatus('camera not available (' + ((e as Error)?.name || 'error') + ') · using surface overlays');
    return false;
  }
}
function stopCamera() {
  if (cam.stream) for (const t of cam.stream.getTracks()) t.stop();
  if (cam.quad) { camera.remove(cam.quad); cam.quad = null; }
  cam.stream = null; cam.state = 'off';
  setCamStatus('off · using surface overlays');
}
function placeCameraQuad() {
  if (!cam.quad) return;
  const c = xrCam() as THREE.PerspectiveCamera;
  const d = 6;
  const fov = (c.projectionMatrix.elements[5] ? 2 * Math.atan(1 / c.projectionMatrix.elements[5]) : THREE.MathUtils.degToRad(c.fov || 70));
  const h = 2 * d * Math.tan(fov / 2) * 1.05;
  const aspect = c.projectionMatrix.elements[5] / c.projectionMatrix.elements[0];
  cam.quad.scale.set(h * aspect, h, 1);
  // put it in front of the active camera
  const wp = new THREE.Vector3(), wq = new THREE.Quaternion();
  c.getWorldPosition(wp); c.getWorldQuaternion(wq);
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(wq);
  cam.quad.position.copy(wp).addScaledVector(fwd, d);
  cam.quad.quaternion.copy(wq);
  // quad is a child of the (non-xr) camera; convert world -> camera local
  camera.updateMatrixWorld();
  cam.quad.position.copy(camera.worldToLocal(cam.quad.position.clone()));
  const cq = new THREE.Quaternion(); camera.getWorldQuaternion(cq);
  cam.quad.quaternion.copy(cq.invert().multiply(wq));
  cam.quad.visible = calmFade > 0.01;
}

// ---------- audio ----------

// ---------- UI wiring ----------
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const gate = $('gate'), page = $('page'), calmFloat = $('calmFloat');
function setStatus(s: string) { $('status').textContent = s; }
function setCamStatus(s: string) { $('camStatus').textContent = s; ($('camBtn') as HTMLButtonElement).textContent = cam.state === 'on' ? 'turn camera warp off' : 'try camera warp'; }

function setIntensity(v: number) {
  settings.intensity = Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
  ($('intensity') as HTMLInputElement).value = String(Math.round(settings.intensity * 100));
  $('intensityVal').textContent = Math.round(settings.intensity * 100) + '%';
  drawPanel();
}
function setCalm(on: boolean) {
  settings.calm = on;
  for (const id of ['calm2d', 'calmFloat']) $(id).textContent = on ? 'CALM (on)' : 'CALM';
  drawPanel();
}
function toggleFx(k: FxKey) {
  settings.fx[k] = !settings.fx[k];
  syncUi();
}
async function startMic() {
  setStatus('asking for mic permission…');
  const ok = await audio.useMic();
  setStatus(audio.status);
  syncUi();
  return ok;
}
function syncUi() {
  for (const k of ['breathe', 'color', 'trails', 'kaleido'] as FxKey[]) {
    const id = 'fx' + k[0].toUpperCase() + k.slice(1);
    $(id).classList.toggle('on', settings.fx[k]);
  }
  const isList = audio.kind === 'playlist';
  $('mic').classList.toggle('on', audio.kind === 'mic');
  $('playlist').classList.toggle('on', isList);
  $('playlist').setAttribute('aria-pressed', String(isList));
  $('trackCount').textContent = trackCounter();
  $('trackTitle').textContent = trackTitle();
  for (const id of ['prev', 'listPlay', 'next']) ($(id) as HTMLButtonElement).disabled = !accepted || audio.tracks.length === 0;
  $('listPlay').textContent = isList && audio.playing ? '❚❚ pause' : '▶ play';
  const pp = $('playpause') as HTMLButtonElement;
  pp.disabled = audio.kind !== 'file';
  pp.textContent = audio.kind === 'file' && audio.playing ? 'pause file' : 'play file';
  pp.classList.toggle('hidden', audio.kind !== 'file');
  drawPanel();
}
audio.onChange = () => { setStatus(audio.status); syncUi(); };
$('playlist').addEventListener('click', () => { if (accepted) void audio.selectPlaylist(); });
$('listPlay').addEventListener('click', () => { if (accepted) void audio.togglePlaylist(); });
$('prev').addEventListener('click', () => { if (accepted) void audio.stepPlaylist(-1); });
$('next').addEventListener('click', () => { if (accepted) void audio.stepPlaylist(1); });
void audio.loadPlaylist();

$('accept').addEventListener('click', () => {
  accepted = true;
  gate.classList.add('hidden');
  page.classList.remove('hidden');
  calmFloat.classList.remove('hidden');
  syncUi();
  void setupEnterButton();
});
($('intensity') as HTMLInputElement).addEventListener('input', (e) => setIntensity(Number((e.target as HTMLInputElement).value) / 100));
$('calm2d').addEventListener('click', () => setCalm(!settings.calm));
calmFloat.addEventListener('click', () => setCalm(!settings.calm));
$('mic').addEventListener('click', () => { void startMic(); });
($('file') as HTMLInputElement).addEventListener('change', async (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (!f) return;
  setStatus('loading ' + f.name + '…');
  await audio.useFile(f);
  setStatus(audio.status);
  syncUi();
});
$('playpause').addEventListener('click', () => { audio.togglePlay(); syncUi(); });
for (const k of ['breathe', 'color', 'trails', 'kaleido'] as FxKey[]) {
  $('fx' + k[0].toUpperCase() + k.slice(1)).addEventListener('click', () => toggleFx(k));
}
$('camBtn').addEventListener('click', () => { if (cam.state === 'on') stopCamera(); else void startCamera(); });

// ---------- XR session ----------
export const AR_OPTIONAL = ['local-floor', 'hand-tracking', 'hit-test', 'plane-detection', 'mesh-detection', 'anchors'];
export const VR_OPTIONAL = ['local-floor', 'hand-tracking'];
let sessionMode: 'immersive-ar' | 'immersive-vr' | null = null;
const sessionLog: { mode: string; init: XRSessionInit; ok: boolean; error?: string }[] = [];

async function setupEnterButton() {
  const btn = $('enter') as HTMLButtonElement;
  if (!navigator.xr) { btn.textContent = 'WebXR not available in this browser'; btn.disabled = true; return; }
  const ar = await navigator.xr.isSessionSupported('immersive-ar').catch(() => false);
  const vr = await navigator.xr.isSessionSupported('immersive-vr').catch(() => false);
  if (!ar && !vr) { btn.textContent = 'VR / MR not supported in this browser'; btn.disabled = true; return; }
  btn.textContent = ar ? 'enter mixed reality' : 'enter VR';
  btn.onclick = () => { void enterXR(ar); };
}
async function enterXR(preferAR: boolean) {
  audio.unlock();
  let session: XRSession | null = null;
  if (preferAR) {
    const init: XRSessionInit = { optionalFeatures: AR_OPTIONAL };
    try { session = await navigator.xr!.requestSession('immersive-ar', init); sessionMode = 'immersive-ar'; sessionLog.push({ mode: 'immersive-ar', init, ok: true }); }
    catch (e) { sessionLog.push({ mode: 'immersive-ar', init, ok: false, error: String(e) }); }
  }
  if (!session) {
    const init: XRSessionInit = { optionalFeatures: VR_OPTIONAL };
    try { session = await navigator.xr!.requestSession('immersive-vr', init); sessionMode = 'immersive-vr'; sessionLog.push({ mode: 'immersive-vr', init, ok: true }); }
    catch (e) { sessionLog.push({ mode: 'immersive-vr', init, ok: false, error: String(e) }); setStatus('could not start XR: ' + String(e)); return; }
  }
  session.addEventListener('end', () => {
    sessionMode = null;
    page.classList.remove('hidden');
    scene.background = new THREE.Color(0x1a1a1f);
  });
  try {
    await renderer.xr.setSession(session);
  } catch (e) {
    sessionMode = null;
    setStatus('could not start the XR view: ' + String(e));
    try { await session.end(); } catch { /* ignore */ }
    return;
  }
  page.classList.add('hidden');
  scene.background = sessionMode === 'immersive-ar' ? null : new THREE.Color(0x07050d);
}

// ---------- frame loop ----------
let last = performance.now();
let slowTime = 0, hueClock = 0;
let fps = 0, frames = 0, fpsT = 0;
const headPos = new THREE.Vector3(), headQuat = new THREE.Quaternion();
let anchorInit = false;
const tmpV = new THREE.Vector3();

function updatePanelPlacement(dt: number) {
  const c = xrCam();
  c.getWorldPosition(headPos); c.getWorldQuaternion(headQuat);
  // left wrist / hand, if tracked and chosen
  let wrist: THREE.Object3D | null = null;
  if (wristToggle && renderer.xr.isPresenting) {
    for (let i = 0; i < 2; i++) {
      const src = hands[i].userData.handedness || grips[i].userData.handedness;
      if (src === 'left') {
        const w = hands[i].joints?.['wrist'];
        if (w && hands[i].visible !== false && w.visible !== false) wrist = w;
        else if (grips[i].visible) wrist = grips[i];
      }
    }
  }
  if (wrist) {
    panelOnWrist = true;
    wrist.updateMatrixWorld();
    const p = new THREE.Vector3().setFromMatrixPosition(wrist.matrixWorld);
    const q = new THREE.Quaternion().setFromRotationMatrix(wrist.matrixWorld);
    p.add(new THREE.Vector3(0, 0.08, 0.02).applyQuaternion(q));
    panel.position.lerp(p, 1 - Math.exp(-dt / 0.08));
    panel.quaternion.slerp(new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(p, headPos, new THREE.Vector3(0, 1, 0))), 1 - Math.exp(-dt / 0.15));
    return;
  }
  panelOnWrist = false;
  // floating low in front: 0.85 m ahead, 0.5 m below eye level, tilted up toward the eyes
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(headQuat); fwd.y = 0; fwd.normalize();
  const target = headPos.clone().addScaledVector(fwd, 0.85); target.y = headPos.y - 0.5;
  if (!anchorInit) { panelAnchor.position.copy(target); anchorInit = true; }
  // lazy follow: only drift after the head turns away, slowly
  const toPanel = panelAnchor.position.clone().sub(headPos); toPanel.y = 0;
  const ang = Math.acos(THREE.MathUtils.clamp(toPanel.normalize().dot(fwd), -1, 1));
  const dist = panelAnchor.position.distanceTo(target);
  if (ang > 0.35 || dist > 0.6) panelAnchor.position.lerp(target, 1 - Math.exp(-dt / 0.9));
  panel.position.copy(panelAnchor.position);
  tmpV.copy(headPos);
  panel.lookAt(tmpV);
}

renderer.setAnimationLoop((time: number, frame?: XRFrame) => {
  const now = time || performance.now();
  const dt = Math.min(0.1, Math.max(0.001, (now - last) / 1000));
  last = now;
  frames++; fpsT += dt;
  if (fpsT >= 1) { fps = frames / fpsT; frames = 0; fpsT = 0; }

  const bands: Bands = audio.update(dt);

  // calm fade: ~1 s to plain passthrough, gentle resume
  calmFade = smooth(calmFade, settings.calm ? 0 : 1, dt, settings.calm ? 0.25 : 0.6);
  if (calmFade < 0.003) calmFade = 0;

  // slow clocks; audio speeds them up only a little
  slowTime += dt * (0.8 + 0.4 * bands.bass);
  hueClock = (hueClock + dt * (settings.fx.color ? 0.012 + 0.01 * bands.mid : 0)) % 1;

  const eff = settings.intensity * calmFade;
  U.uTime.value = slowTime;
  U.uHue.value = hueClock;
  U.uIntensity.value = eff;
  U.uBreathe.value = settings.fx.breathe ? eff * (0.6 + 0.8 * bands.bass + 0.4 * bands.beat) : 0;
  U.uColorOn.value = smooth(U.uColorOn.value, settings.fx.color ? 1 : 0, dt, 0.5);
  U.uKaleidoOn.value = smooth(U.uKaleidoOn.value, settings.fx.kaleido ? 1 : 0, dt, 0.5);
  U.uBass.value = bands.bass; U.uMid.value = bands.mid; U.uHigh.value = bands.high;
  for (const m of [planeMat, meshMat, domeMat]) {
    m.uniforms.uTime.value = slowTime; m.uniforms.uHue.value = hueClock; m.uniforms.uIntensity.value = eff;
    m.uniforms.uBreathe.value = U.uBreathe.value; m.uniforms.uColorOn.value = U.uColorOn.value; m.uniforms.uKaleidoOn.value = U.uKaleidoOn.value;
    m.uniforms.uBass.value = bands.bass; m.uniforms.uMid.value = bands.mid; m.uniforms.uHigh.value = bands.high;
  }

  // surfaces
  if (frame && renderer.xr.isPresenting) {
    const ref = renderer.xr.getReferenceSpace();
    if (ref) {
      try { syncMeshes(frame, ref); } catch { /* mesh detection unavailable */ }
      try { syncPlanes(frame, ref); } catch { /* plane detection unavailable */ }
    }
  }
  // prefer mesh skin; planes fill in if there's no mesh
  const hasMesh = meshes.size > 0, hasPlanes = planes.size > 0;
  surfaceMode = hasMesh ? 'mesh' : hasPlanes ? 'planes' : 'dome';
  for (const s of meshes.values()) s.obj.visible = hasMesh;
  for (const s of planes.values()) s.obj.visible = !hasMesh && hasPlanes;
  dome.visible = !hasMesh && !hasPlanes;
  dome.position.set(headPos.x, headPos.y, headPos.z);

  // trails
  const trailsOn = settings.fx.trails && eff > 0.005;
  for (let i = 0; i < 2; i++) {
    const g = grips[i], h = hands[i];
    const ct = trails[i * 2], ht = trails[i * 2 + 1];
    if (renderer.xr.isPresenting && trailsOn && g.visible) { g.getWorldPosition(tmpV); ct.push(tmpV); } else { ct.pts.length = 0; ct.mesh.visible = false; }
    const wrist = h.joints?.['wrist'];
    if (renderer.xr.isPresenting && trailsOn && wrist && h.visible) { wrist.getWorldPosition(tmpV); ht.push(tmpV); } else { ht.pts.length = 0; ht.mesh.visible = false; }
  }

  // panel
  if (accepted) {
    panel.visible = true;
    updatePanelPlacement(dt);
    if (renderer.xr.isPresenting) {
      let hov = '';
      for (let i = 0; i < 2; i++) {
        const hit = panelHit(controllers[i]);
        rays[i].visible = !!hit || controllers[i].visible;
        if (hit) { const b = buttonAt(hit.u, hit.v); if (b) hov = b.id; cursor.position.set((hit.u - 0.5) * PANEL_W, (hit.v - 0.5) * PANEL_H, 0.003); cursor.visible = true; }
      }
      if (!cursor.visible || !hov) cursor.visible = !!hov;
      if (hov !== hoverId) { hoverId = hov; drawPanel(); }
    }
  } else panel.visible = false;

  // camera warp feedback
  if (cam.state === 'on' && cam.mat && cam.rtA && cam.rtB && cam.quad) {
    placeCameraQuad();
    cam.mat.uniforms.uTrailsOn.value = settings.fx.trails ? 1 : 0;
    cam.mat.uniforms.uPrev.value = cam.rtA.texture;
    const prevTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(cam.rtB);
    // draw feedback pass: reuse material by rendering quad in copy scene
    const copyMesh = cam.copyScene.children[0] as THREE.Mesh;
    const savedMat = copyMesh.material;
    copyMesh.material = cam.mat;
    renderer.render(cam.copyScene, cam.copyCam);
    copyMesh.material = savedMat;
    renderer.setRenderTarget(prevTarget);
    [cam.rtA, cam.rtB] = [cam.rtB, cam.rtA];
    (cam.quad.material as THREE.MeshBasicMaterial).map = cam.rtA.texture;
    // show the processed image on the quad
    if (!(cam.quad.userData.shown)) {
      cam.quad.material = new THREE.MeshBasicMaterial({ map: cam.rtA.texture, depthTest: false, depthWrite: false, transparent: true });
      cam.quad.userData.shown = true;
    }
    const qm = cam.quad.material as THREE.MeshBasicMaterial;
    qm.map = cam.rtA.texture;
    qm.opacity = calmFade;
    // in VR (no passthrough) hide it; it's meant to sit over passthrough
    cam.quad.visible = sessionMode !== 'immersive-vr' && calmFade > 0.01;
  }

  renderer.render(scene, camera);

  // 2D meters (cheap, once a frame is fine)
  ($('mBass') as HTMLElement).style.width = Math.round(bands.bass * 100) + '%';
  ($('mMid') as HTMLElement).style.width = Math.round(bands.mid * 100) + '%';
  ($('mHigh') as HTMLElement).style.width = Math.round(bands.high * 100) + '%';
  ($('mBeat') as HTMLElement).style.width = Math.round(bands.beat * 100) + '%';
});

// track handedness
for (let i = 0; i < 2; i++) {
  const mark = (e: THREE.Event & { data?: XRInputSource }) => {
    const hd = e.data?.handedness;
    controllers[i].userData.handedness = hd; grips[i].userData.handedness = hd; hands[i].userData.handedness = hd;
  };
  controllers[i].addEventListener('connected', mark as never);
  hands[i].addEventListener('connected', mark as never);
}

// desktop preview: gentle orbit-free view, dome visible
dome.visible = true;

// ---------- test / debug hook ----------
(window as unknown as { __trip: unknown }).__trip = {
  settings,
  audio,
  sessionLog,
  state: () => ({
    accepted, intensity: settings.intensity, calm: settings.calm, calmFade, fx: { ...settings.fx },
    audio: { kind: audio.kind, status: audio.status, bands: { ...audio.bands } },
    camera: cam.state, surfaceMode, sessionMode, fps, panelOnWrist,
    planes: planes.size, meshes: meshes.size, presenting: renderer.xr.isPresenting,
  }),
  setIntensity, setCalm, toggleFx, startCamera, startMic,
  drawPanelCanvas: () => panelCanvas.toDataURL(),
  panelButtons: () => buttons.map(({ id, x, y, w, h }) => ({ id, x, y, w, h })),
  pressPanel: (id: string) => { const b = buttons.find((x) => x.id === id); if (b && accepted) b.act(); drawPanel(); },
  playlist: () => ({ count: audio.tracks.length, index: audio.trackIndex, title: audio.currentTrack?.title || '', playing: audio.playing,
    src: audio.playlistElement?.currentSrc || audio.playlistElement?.src || '', time: audio.playlistElement?.currentTime || 0,
    paused: audio.playlistElement ? audio.playlistElement.paused : true, duration: audio.playlistElement?.duration || 0 }),
  seekPlaylistEnd: () => { const el = audio.playlistElement; if (el && Number.isFinite(el.duration)) el.currentTime = Math.max(0, el.duration - 0.4); },
  connectTestNode: (n: AudioNode) => audio.connectTestNode(n),
};
