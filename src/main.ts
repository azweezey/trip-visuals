import * as THREE from 'three';
import { AudioEngine, smooth, type Bands } from './audio';
import { LaserDetector, LW, LH, type LaserSensitivity } from './laser';
import { SKIN_VERT, SKIN_FRAG, DOME_VERT, DOME_FRAG, TRAIL_VERT, TRAIL_FRAG, CAM_VERT, CAM_FRAG, GAZE_VERT, GAZE_FRAG } from './shaders';

// ---------- audio ----------
const audio = new AudioEngine();

// ---------- settings ----------
type FxKey = 'breathe' | 'color' | 'trails' | 'kaleido' | 'pattern' | 'gaze';
type PatternMode = 'auto' | 'spiral' | 'tunnel' | 'honeycomb' | 'cobweb';
const PATTERN_MODES: PatternMode[] = ['auto', 'spiral', 'tunnel', 'honeycomb', 'cobweb'];
const settings = {
  intensity: 0.25,
  fx: { breathe: true, color: true, trails: true, kaleido: true, pattern: true, gaze: false } as Record<FxKey, boolean>,
  pattern: 'auto' as PatternMode,
  laser: false,
  laserSens: 'medium' as LaserSensitivity,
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
  uDrift: { value: 0 },
  uSwell: { value: 0 },
  uSpin: { value: 0 },
  uPatternOn: { value: 1 },
  uWTunnel: { value: 1 },
  uWFunnel: { value: 0 },
  uWSpiral: { value: 0 },
  uWHoney: { value: 0 },
  uWCobweb: { value: 0 },
};
const skinMat = (edgeFade: number) => new THREE.ShaderMaterial({
  vertexShader: SKIN_VERT, fragmentShader: SKIN_FRAG,
  uniforms: { ...THREE.UniformsUtils.clone(U), uEdgeFade: { value: edgeFade }, uCentre: { value: new THREE.Vector3() } },
  transparent: true, depthWrite: false, side: THREE.DoubleSide,
  blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
});
const planeMat = skinMat(1);
const meshMat = skinMat(0);

// fallback dome
const domeMat = new THREE.ShaderMaterial({
  vertexShader: DOME_VERT, fragmentShader: DOME_FRAG, uniforms: { ...THREE.UniformsUtils.clone(U), uDomeCentre: { value: new THREE.Vector2() } },
  transparent: true, depthWrite: false, side: THREE.BackSide,
  blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
});
const dome = new THREE.Mesh(new THREE.SphereGeometry(12, 32, 20), domeMat);
dome.position.y = 1.5;
dome.frustumCulled = false;
scene.add(dome);

// optional soft gaze field: low-opacity form constants on a disc that follows the gaze, centre wandering
const gazeMat = new THREE.ShaderMaterial({
  vertexShader: GAZE_VERT, fragmentShader: GAZE_FRAG,
  uniforms: { ...THREE.UniformsUtils.clone(U), uGazeCentre: { value: new THREE.Vector2() } },
  transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide,
  blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
});
const gazeField = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 2.2), gazeMat);
gazeField.renderOrder = 4;
gazeField.frustumCulled = false;
gazeField.visible = false;
camera.add(gazeField);
gazeField.position.set(0, 0, -1.6);
scene.add(gazeField);
camera.remove(gazeField);

// ---------- laser mode ----------
const laserDet = new LaserDetector();
const laserCanvas = document.createElement('canvas');
laserCanvas.width = LW; laserCanvas.height = LH;
const laserCtx = laserCanvas.getContext('2d', { willReadFrequently: true })!;
const LASER_W = 640, LASER_H = 480;
const laserOut = document.createElement('canvas');
laserOut.width = LASER_W; laserOut.height = LASER_H;
const lo = laserOut.getContext('2d')!;
const laserTex = new THREE.CanvasTexture(laserOut);
laserTex.colorSpace = THREE.SRGBColorSpace;
laserTex.premultiplyAlpha = true; // additive One/One ignores alpha, so upload premultiplied color
const laserQuad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({
  map: laserTex, transparent: true, depthTest: false, depthWrite: false,
  blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
}));
laserQuad.frustumCulled = false;
laserQuad.renderOrder = 5;
laserQuad.visible = false;
scene.add(laserQuad);
let laserLevel = 0;        // smoothed on/off
let laserDetectAcc = 0;
let laserUnavailable = false; // camera denied or unsupported
let laserNote = '';
let laserActivityForClock = 0;
let warpWanted = false;

function laserCameraReady() { return cam.state === 'on' && !!cam.video; }

async function setLaserMode(on: boolean) {
  if (on) {
    if (laserUnavailable && cam.state !== 'on') { syncUi(); return; }
    if (!laserCameraReady()) {
      const ok = await startCamera(false);
      if (!ok) {
        laserUnavailable = true;
        laserNote = 'laser mode needs the camera, which was not available';
        settings.laser = false;
        syncUi();
        return;
      }
    }
    settings.laser = true;
    laserNote = '';
  } else settings.laser = false;
  syncUi();
}
function stepLaserSens(d: number) {
  const order: LaserSensitivity[] = ['low', 'medium', 'high'];
  const i = Math.max(0, Math.min(2, order.indexOf(settings.laserSens) + d));
  settings.laserSens = order[i];
  syncUi();
}

function processLaser(dt: number) {
  let blobs = null;
  laserDetectAcc += dt;
  if (settings.laser && laserCameraReady() && laserDetectAcc >= 1 / 30) {
    laserDetectAcc = 0;
    const v = cam.video!;
    if (v.readyState >= 2) {
      laserCtx.drawImage(v, 0, 0, LW, LH);
      const img = laserCtx.getImageData(0, 0, LW, LH);
      blobs = laserDet.detect(img.data, settings.laserSens);
    }
  }
  laserDet.update(dt, trailClock, blobs);
  laserActivityForClock = settings.laser ? laserDet.activity : smooth(laserActivityForClock, 0, dt, 1.0);
}

function drawLaserOverlay() {
  lo.clearRect(0, 0, LASER_W, LASER_H);
  const gain = laserLevel * calmFade * settings.intensity;
  if (gain <= 0.003) return;
  lo.globalCompositeOperation = 'lighter';
  const now = trailClock;
  for (const t of laserDet.tracks) {
    const col = laserColour(t.r, t.g, t.b);
    // bloom: soft form-constant pattern (rings + spokes + a slow spiral) that grows and fades over seconds
    if (t.bloom > 0.005) {
      const grow = 0.35 + 0.65 * t.bloom;
      const R = LASER_H * 0.16 * grow;
      const cx = t.x * LASER_W, cy = t.y * LASER_H;
      const a = 0.22 * t.bloom * gain;
      const g = lo.createRadialGradient(cx, cy, R * 0.08, cx, cy, R);
      g.addColorStop(0, rgba(col, a * 0.55));
      g.addColorStop(0.45, rgba(col, a * 0.28));
      g.addColorStop(1, rgba(col, 0));
      lo.fillStyle = g;
      lo.beginPath(); lo.arc(cx, cy, R, 0, Math.PI * 2); lo.fill();
      lo.lineCap = 'round';
      // tunnel rings
      for (let k = 1; k <= 4; k++) {
        const rr = R * (0.18 + 0.18 * k + 0.025 * Math.sin(driftClock * 0.45 + k));
        lo.lineWidth = 2.2;
        lo.strokeStyle = rgba(col, a * 0.7 * (1 - k / 5));
        lo.beginPath(); lo.arc(cx, cy, rr, 0, Math.PI * 2); lo.stroke();
      }
      // cobweb spokes
      const spin = driftClock * 0.12;
      for (let k = 0; k < 8; k++) {
        const ang = spin + (k * Math.PI) / 4;
        lo.lineWidth = 1.6;
        lo.strokeStyle = rgba(col, a * 0.45);
        lo.beginPath();
        lo.moveTo(cx + Math.cos(ang) * R * 0.12, cy + Math.sin(ang) * R * 0.12);
        lo.lineTo(cx + Math.cos(ang) * R * 0.92, cy + Math.sin(ang) * R * 0.92);
        lo.stroke();
      }
      // slow spiral arms
      lo.lineWidth = 2;
      for (let arm = 0; arm < 3; arm++) {
        lo.strokeStyle = rgba(col, a * 0.55);
        lo.beginPath();
        for (let i = 0; i <= 28; i++) {
          const u = i / 28;
          const ang = spin * 1.4 + arm * (Math.PI * 2 / 3) + u * 3.4;
          const rr = R * (0.1 + 0.82 * u);
          const x = cx + Math.cos(ang) * rr, y = cy + Math.sin(ang) * rr;
          if (i === 0) lo.moveTo(x, y); else lo.lineTo(x, y);
        }
        lo.stroke();
      }
    }
    // glowing trail with exponential decay
    const pts = t.trail;
    if (pts.length > 1) {
      lo.lineCap = 'round';
      for (let i = 0; i < pts.length - 1; i++) {
        const age = now - pts[i].t;
        const fade = Math.exp(-age / 1.6);
        const a = 0.55 * fade * Math.max(t.presence, 0.15) * gain;
        if (a < 0.004) continue;
        lo.strokeStyle = rgba(col, a * 0.35);
        lo.lineWidth = 16 * fade + 4;
        lo.beginPath(); lo.moveTo(pts[i].x * LASER_W, pts[i].y * LASER_H); lo.lineTo(pts[i + 1].x * LASER_W, pts[i + 1].y * LASER_H); lo.stroke();
        lo.strokeStyle = rgba(col, a);
        lo.lineWidth = 5 * fade + 1.5;
        lo.beginPath(); lo.moveTo(pts[i].x * LASER_W, pts[i].y * LASER_H); lo.lineTo(pts[i + 1].x * LASER_W, pts[i + 1].y * LASER_H); lo.stroke();
      }
    }
  }
  lo.globalCompositeOperation = 'source-over';
  capLaserLuminance();
  laserTex.needsUpdate = true;
}
// Laser overlay is additive, so cap its own luminance. It must never turn a laser into a brighter flash.
const LASER_LUMA_CAP = 0.42;
function capLaserLuminance() {
  const img = lo.getImageData(0, 0, LASER_W, LASER_H);
  const d = img.data;
  let changed = false;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3] / 255;
    if (a <= 0) continue;
    const L = (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255 * a;
    if (L > LASER_LUMA_CAP) {
      const k = LASER_LUMA_CAP / L;
      d[i] = Math.round(d[i] * k); d[i + 1] = Math.round(d[i + 1] * k); d[i + 2] = Math.round(d[i + 2] * k);
      changed = true;
    }
  }
  if (changed) lo.putImageData(img, 0, 0);
}
function laserColour(r: number, g: number, b: number): [number, number, number] {
  // normalise so the hue is kept but brightness is bounded
  const m = Math.max(r, g, b, 0.001);
  return [r / m, g / m, b / m];
}
function rgba(c: [number, number, number], a: number) {
  return 'rgba(' + Math.round(c[0] * 255) + ',' + Math.round(c[1] * 255) + ',' + Math.round(c[2] * 255) + ',' + Math.max(0, Math.min(1, a)).toFixed(3) + ')';
}
function placeLaserQuad() {
  const c = xrCam() as THREE.PerspectiveCamera;
  const d = 5.5;
  const pm = c.projectionMatrix.elements;
  const fov = pm[5] ? 2 * Math.atan(1 / pm[5]) : THREE.MathUtils.degToRad(70);
  const h = 2 * d * Math.tan(fov / 2) * 1.05;
  const aspect = pm[5] / pm[0];
  laserQuad.scale.set(h * aspect, h, 1);
  const wp = new THREE.Vector3(), wq = new THREE.Quaternion();
  c.getWorldPosition(wp); c.getWorldQuaternion(wq);
  laserQuad.position.copy(wp).add(new THREE.Vector3(0, 0, -d).applyQuaternion(wq));
  laserQuad.quaternion.copy(wq);
}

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
const TRAIL_N = 64;
const TRAIL_LIFE = 3.2; // seconds before a sample is dropped
class Trail {
  mesh: THREE.Mesh;
  pts: { p: THREE.Vector3; t: number }[] = [];
  age: Float32Array;
  pos: Float32Array;
  constructor() {
    const g = new THREE.BufferGeometry();
    this.pos = new Float32Array(TRAIL_N * 2 * 3);
    const age = new Float32Array(TRAIL_N * 2), side = new Float32Array(TRAIL_N * 2);
    this.age = age;
    const idx: number[] = [];
    for (let i = 0; i < TRAIL_N; i++) {
      age[i * 2] = age[i * 2 + 1] = 0;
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
  push(p: THREE.Vector3, now: number) {
    if (this.pts.length === 0 || this.pts[0].p.distanceToSquared(p) > 0.000004) this.pts.unshift({ p: p.clone(), t: now });
    this.rebuild(now);
  }
  rebuild(now: number) {
    while (this.pts.length && now - this.pts[this.pts.length - 1].t > TRAIL_LIFE) this.pts.pop();
    if (this.pts.length > TRAIL_N) this.pts.length = TRAIL_N;
    const n = this.pts.length;
    this.mesh.visible = n > 2;
    if (n < 3) return;
    const camPos = new THREE.Vector3();
    xrCam().getWorldPosition(camPos);
    const dir = new THREE.Vector3(), view = new THREE.Vector3(), sideV = new THREE.Vector3();
    for (let i = 0; i < TRAIL_N; i++) {
      const sp = this.pts[Math.min(i, n - 1)];
      const p = sp.p;
      const q = this.pts[Math.min(i + 1, n - 1)].p;
      this.age[i * 2] = this.age[i * 2 + 1] = Math.max(0, now - sp.t);
      dir.subVectors(p, q);
      if (dir.lengthSq() < 1e-8) dir.set(0, 1, 0);
      view.subVectors(camPos, p);
      sideV.crossVectors(dir, view).normalize();
      const w = 0.016 * Math.exp(-(now - sp.t) / 2.4) + 0.003; // soft, stays wide longer
      this.pos.set([p.x - sideV.x * w, p.y - sideV.y * w, p.z - sideV.z * w], i * 6);
      this.pos.set([p.x + sideV.x * w, p.y + sideV.y * w, p.z + sideV.z * w], i * 6 + 3);
    }
    this.mesh.geometry.attributes.position.needsUpdate = true;
    this.mesh.geometry.attributes.aAge.needsUpdate = true;
  }
}
const trailMat = new THREE.ShaderMaterial({
  vertexShader: TRAIL_VERT, fragmentShader: TRAIL_FRAG,
  uniforms: { uHue: U.uHue, uIntensity: U.uIntensity, uColorOn: U.uColorOn, uHigh: U.uHigh, uTrailTau: { value: 1.1 } },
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
const PW = 768, PH = 950;
const panelCanvas = document.createElement('canvas');
panelCanvas.width = PW; panelCanvas.height = PH;
const pctx = panelCanvas.getContext('2d')!;
const panelTex = new THREE.CanvasTexture(panelCanvas);
panelTex.colorSpace = THREE.SRGBColorSpace;
const PANEL_W = 0.46, PANEL_H = PANEL_W * PH / PW;
const panel = new THREE.Mesh(new THREE.PlaneGeometry(PANEL_W, PANEL_H), new THREE.MeshBasicMaterial({ map: panelTex, transparent: true }));
panel.renderOrder = 10;
scene.add(panel);
const panelAnchor = new THREE.Group(); // floating-low-in-front anchor, follows head slowly
scene.add(panelAnchor);
let panelOnWrist = false;
let panelHidden = false; // proof screenshots only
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
  { id: 'pattern', x: 24, y: 650, w: 354, h: 80, label: () => 'pattern', kind: 'toggle', on: () => settings.fx.pattern, act: () => toggleFx('pattern') },
  { id: 'gaze', x: 390, y: 650, w: 354, h: 80, label: () => 'gaze field', kind: 'toggle', on: () => settings.fx.gaze, act: () => toggleFx('gaze') },
  { id: 'pAuto', x: 24, y: 742, w: 136, h: 84, label: () => 'auto', kind: 'toggle', on: () => settings.pattern === 'auto', act: () => setPattern('auto') },
  { id: 'pSpiral', x: 170, y: 742, w: 136, h: 84, label: () => 'spiral', kind: 'toggle', on: () => settings.pattern === 'spiral', act: () => setPattern('spiral') },
  { id: 'pTunnel', x: 316, y: 742, w: 136, h: 84, label: () => 'tunnel', kind: 'toggle', on: () => settings.pattern === 'tunnel', act: () => setPattern('tunnel') },
  { id: 'pHoney', x: 462, y: 742, w: 136, h: 84, label: () => 'honeycomb', kind: 'toggle', on: () => settings.pattern === 'honeycomb', act: () => setPattern('honeycomb') },
  { id: 'pCobweb', x: 608, y: 742, w: 136, h: 84, label: () => 'cobweb', kind: 'toggle', on: () => settings.pattern === 'cobweb', act: () => setPattern('cobweb') },
  { id: 'laser', x: 24, y: 838, w: 300, h: 88, label: () => (laserUnavailable && cam.state !== 'on' ? 'laser mode (no camera)' : 'laser mode'), kind: 'toggle', on: () => settings.laser, act: () => { void setLaserMode(!settings.laser); } },
  { id: 'laserMinus', x: 336, y: 838, w: 100, h: 88, label: () => '−', kind: 'btn', act: () => stepLaserSens(-1) },
  { id: 'laserSens', x: 446, y: 838, w: 188, h: 88, label: () => 'laser: ' + settings.laserSens, kind: 'btn', act: () => stepLaserSens(settings.laserSens === 'high' ? -2 : 1) },
  { id: 'laserPlus', x: 644, y: 838, w: 100, h: 88, label: () => '+', kind: 'btn', act: () => stepLaserSens(1) },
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
    const disabled = b.id === 'laser' && laserUnavailable && cam.state !== 'on';
    rr(b.x, b.y, b.w, b.h, 18);
    c.fillStyle = disabled ? '#1a1626' : b.kind === 'calm' ? (settings.calm ? '#1d9a80' : '#0f6b5a') : (on || b.id === 'listPlay') ? '#4a2f8f' : '#261a45';
    c.fill();
    c.lineWidth = hov ? 6 : 3; c.strokeStyle = b.kind === 'calm' ? '#7dffd8' : hov ? '#ffffff' : '#8d74e6'; c.stroke();
    c.fillStyle = disabled ? '#7d7494' : '#ffffff';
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
  if (b.id === 'laser' && laserUnavailable && cam.state !== 'on') return;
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
async function startCamera(showWarp = true): Promise<boolean> {
  if (showWarp) warpWanted = true;
  if (cam.state === 'on') { if (showWarp) setCamStatus('camera warp on'); return true; }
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
    laserUnavailable = false;
    setCamStatus(warpWanted ? 'camera warp on' : 'camera on for laser mode');
    return true;
  } catch (e) {
    cam.state = 'denied';
    setCamStatus('camera not available (' + ((e as Error)?.name || 'error') + ') · using surface overlays');
    return false;
  }
}
function stopCamera() {
  warpWanted = false;
  if (settings.laser) { settings.laser = false; }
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
function setCamStatus(s: string) { $('camStatus').textContent = s; ($('camBtn') as HTMLButtonElement).textContent = cam.state === 'on' && warpWanted ? 'turn camera warp off' : 'try camera warp'; }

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
function setPattern(m: PatternMode) {
  settings.pattern = m;
  if (!settings.fx.pattern) settings.fx.pattern = true; // picking a pattern turns patterns on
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
  for (const k of ['breathe', 'color', 'trails', 'kaleido', 'pattern', 'gaze'] as FxKey[]) {
    const id = 'fx' + k[0].toUpperCase() + k.slice(1);
    $(id).classList.toggle('on', settings.fx[k]);
  }
  for (const m of PATTERN_MODES) {
    const el = $('pat' + m[0].toUpperCase() + m.slice(1));
    el.classList.toggle('on', settings.pattern === m);
    el.setAttribute('aria-pressed', String(settings.pattern === m));
  }
  const isList = audio.kind === 'playlist';
  $('mic').classList.toggle('on', audio.kind === 'mic');
  $('playlist').classList.toggle('on', isList);
  $('playlist').setAttribute('aria-pressed', String(isList));
  $('trackCount').textContent = trackCounter();
  $('trackTitle').textContent = trackTitle();
  for (const id of ['prev', 'listPlay', 'next']) ($(id) as HTMLButtonElement).disabled = !accepted || audio.tracks.length === 0;
  $('listPlay').textContent = isList && audio.playing ? '❚❚ pause' : '▶ play';
  const laserOff = laserUnavailable && cam.state !== 'on';
  const lb = $('laserBtn') as HTMLButtonElement;
  lb.disabled = !accepted || laserOff;
  lb.classList.toggle('on', settings.laser);
  $('laserNote').textContent = laserOff ? 'laser mode needs the camera, which was not available' : (settings.laser ? 'laser mode on · sensitivity ' : 'laser mode off · sensitivity ') + settings.laserSens;
  $('laserSensVal').textContent = settings.laserSens;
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
for (const k of ['breathe', 'color', 'trails', 'kaleido', 'pattern', 'gaze'] as FxKey[]) {
  $('fx' + k[0].toUpperCase() + k.slice(1)).addEventListener('click', () => toggleFx(k));
}
for (const m of PATTERN_MODES) {
  $('pat' + m[0].toUpperCase() + m.slice(1)).addEventListener('click', () => setPattern(m));
}
$('laserBtn').addEventListener('click', () => { if (accepted) void setLaserMode(!settings.laser); });
$('laserMinus').addEventListener('click', () => stepLaserSens(-1));
$('laserPlus').addEventListener('click', () => stepLaserSens(1));
$('camBtn').addEventListener('click', () => { if (cam.state === 'on' && warpWanted) stopCamera(); else void startCamera(true); syncUi(); });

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
let trailClock = 0; // seconds, for trail sample ages

// ---------- shared music clock ----------
let musicClock = 0;     // seconds, speed follows smoothed energy
let beatPhase = 0;      // 0..1 within the estimated beat
let beatPeriod = 0.5;   // seconds, smoothed
let lastBeatAt = -10;
let prevBeat = 0;
let energy = 0;         // smoothed overall energy
let swell = 0;          // slow breathing signal, -1..1
let huePhase = 0;
let driftClock = 0;
let spinClock = 0;
let morphPos = 0;       // position in the auto pattern cycle
const FORM_KEYS = ['tunnel', 'funnel', 'spiral', 'honeycomb', 'cobweb'] as const;
type FormKey = typeof FORM_KEYS[number];
const weights: Record<FormKey, number> = { tunnel: 1, funnel: 0, spiral: 0, honeycomb: 0, cobweb: 0 };
let patternLevel = 1;
let gazeLevel = 0;

function updateMusicClock(dt: number, b: Bands) {
  trailClock += dt;
  energy = smooth(energy, b.level, dt, 0.6);
  // onset: beat envelope rising through a threshold
  const onset = b.beat > 0.35 && prevBeat <= 0.35;
  prevBeat = b.beat;
  if (onset) {
    const gap = trailClock - lastBeatAt;
    if (gap > 0.28 && gap < 1.5) beatPeriod = smooth(beatPeriod, gap, 1, 0.35);
    lastBeatAt = trailClock;
    // ease the phase toward the beat instead of snapping
    const err = beatPhase > 0.5 ? beatPhase - 1 : beatPhase;
    beatPhase -= err * 0.25;
    if (beatPhase < 0) beatPhase += 1;
  }
  beatPhase = (beatPhase + dt / beatPeriod) % 1;
  const speed = 0.75 + 0.45 * energy + 0.15 * b.beat + 0.18 * laserActivityForClock; // laser activity nudges the shared clock
  musicClock += dt * speed;
  driftClock += dt * speed;
  spinClock += dt * 0.035 * speed;                  // very slow rotation
  huePhase = (huePhase + dt * (0.010 + 0.012 * energy) * speed) % 1;
  // breathing: one swell per ~2 beats, smoothed, always slower than ~1 Hz
  const swellTarget = Math.sin(musicClock * 0.62);
  swell = smooth(swell, swellTarget, dt, 0.25);

  // pattern morph: auto cycles through the five forms, ~16 s each, crossfading over ~6 s
  morphPos += dt * speed / 16;
  const target: Record<FormKey, number> = { tunnel: 0, funnel: 0, spiral: 0, honeycomb: 0, cobweb: 0 };
  if (settings.pattern === 'auto') {
    const n = FORM_KEYS.length;
    const x = morphPos % n;
    const i = Math.floor(x), f = x - i;
    const blend = f < 0.62 ? 0 : (f - 0.62) / 0.38;
    const e = blend * blend * (3 - 2 * blend);
    target[FORM_KEYS[i]] = 1 - e;
    target[FORM_KEYS[(i + 1) % n]] = e;
  } else if (settings.pattern === 'tunnel') {
    // tunnel/funnel is one Klüver constant: rings with faint rays
    target.tunnel = 0.85; target.funnel = 0.15;
  } else target[settings.pattern] = 1;
  for (const k of FORM_KEYS) weights[k] = smooth(weights[k], target[k], dt, 1.6);
  patternLevel = smooth(patternLevel, settings.fx.pattern ? 1 : 0, dt, 0.8);
  gazeLevel = smooth(gazeLevel, settings.fx.gaze && settings.fx.pattern ? 1 : 0, dt, 0.8);
}

function dominantPattern(): string {
  let best: FormKey = 'tunnel';
  for (const k of FORM_KEYS) if (weights[k] > weights[best]) best = k;
  return best;
}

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
  const dtCalm = Math.min(0.25, Math.max(0.001, (now - last) / 1000)); // CALM keeps its ~1 s fade even on slow frames
  last = now;
  frames++; fpsT += dt;
  if (fpsT >= 1) { fps = frames / fpsT; frames = 0; fpsT = 0; }

  const bands: Bands = audio.update(dt);

  // calm fade: ~1 s to plain passthrough, gentle resume
  calmFade = smooth(calmFade, settings.calm ? 0 : 1, dtCalm, settings.calm ? 0.25 : 0.6);
  if (calmFade < 0.003) calmFade = 0;

  // One shared, smoothed music clock drives breathing, hue, drift, pattern morph and trail length,
  // so the effects move together (QRI: coupled effects look more convincing).
  // Beat phase: a smoothed tempo estimate from beat onsets advances a phase that eases toward each beat.
  updateMusicClock(dt, bands);
  slowTime = musicClock;
  hueClock = settings.fx.color ? huePhase : hueClock;

  const eff = settings.intensity * calmFade;
  U.uTime.value = slowTime;
  U.uHue.value = hueClock;
  U.uIntensity.value = eff;
  U.uBreathe.value = settings.fx.breathe ? eff * (0.6 + 0.8 * bands.bass + 0.4 * bands.beat) : 0;
  U.uColorOn.value = smooth(U.uColorOn.value, settings.fx.color ? 1 : 0, dt, 0.5);
  U.uKaleidoOn.value = smooth(U.uKaleidoOn.value, settings.fx.kaleido ? 1 : 0, dt, 0.5);
  U.uBass.value = bands.bass; U.uMid.value = bands.mid; U.uHigh.value = bands.high;
  U.uDrift.value = driftClock;
  U.uSwell.value = swell;
  U.uSpin.value = spinClock;
  U.uPatternOn.value = patternLevel;
  U.uWTunnel.value = weights.tunnel; U.uWFunnel.value = weights.funnel; U.uWSpiral.value = weights.spiral;
  U.uWHoney.value = weights.honeycomb; U.uWCobweb.value = weights.cobweb;
  trailMat.uniforms.uTrailTau.value = 0.95 + 0.5 * energy + 0.25 * bands.beat;
  // wandering centres: slow Lissajous paths driven by the shared clock
  const wander = (phase: number, ax: number, ay: number) => new THREE.Vector3(
    ax * Math.sin(driftClock * 0.045 + phase), ay * Math.sin(driftClock * 0.031 + phase * 1.7 + 1.0), 0);
  const cw = wander(0, 0.55, 0.4);
  for (const m of [planeMat, meshMat]) {
    // planes are XZ, so put the wander in x/z; mesh skins choose axes per triangle from the same vector
    m.uniforms.uCentre.value.set(cw.x, cw.y, cw.y * 0.8 + cw.x * 0.2);
  }
  const dw = wander(2.0, 0.5, 0.35);
  domeMat.uniforms.uDomeCentre.value.set(dw.x, dw.y);
  const gw = wander(4.0, 0.22, 0.18);
  gazeMat.uniforms.uGazeCentre.value.set(gw.x, gw.y);
  gazeField.visible = gazeLevel * eff > 0.004;
  for (const m of [planeMat, meshMat, domeMat, gazeMat]) {
    m.uniforms.uDrift.value = driftClock; m.uniforms.uSwell.value = swell; m.uniforms.uSpin.value = spinClock;
    m.uniforms.uPatternOn.value = m === gazeMat ? gazeLevel : patternLevel;
    m.uniforms.uWTunnel.value = weights.tunnel; m.uniforms.uWFunnel.value = weights.funnel; m.uniforms.uWSpiral.value = weights.spiral;
    m.uniforms.uWHoney.value = weights.honeycomb; m.uniforms.uWCobweb.value = weights.cobweb;
    m.uniforms.uHue.value = hueClock;
  }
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
    if (renderer.xr.isPresenting && trailsOn && g.visible) { g.getWorldPosition(tmpV); ct.push(tmpV, trailClock); }
    else if (renderer.xr.isPresenting && ct.pts.length) { ct.rebuild(trailClock); } // let the trail fade out instead of vanishing
    else { ct.pts.length = 0; ct.mesh.visible = false; }
    const wrist = h.joints?.['wrist'];
    if (renderer.xr.isPresenting && trailsOn && wrist && h.visible) { wrist.getWorldPosition(tmpV); ht.push(tmpV, trailClock); }
    else if (renderer.xr.isPresenting && ht.pts.length) { ht.rebuild(trailClock); }
    else { ht.pts.length = 0; ht.mesh.visible = false; }
  }

  // panel
  if (accepted && !panelHidden) {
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
    cam.quad.visible = warpWanted && sessionMode !== 'immersive-vr' && calmFade > 0.01;
  }

  if (gazeField.visible) {
    const c = xrCam();
    const wp = new THREE.Vector3(), wq = new THREE.Quaternion();
    c.getWorldPosition(wp); c.getWorldQuaternion(wq);
    gazeField.position.copy(wp).add(new THREE.Vector3(0, 0, -1.6).applyQuaternion(wq));
    gazeField.quaternion.copy(wq);
    const dist = 1.6;
    const pm = (c as THREE.PerspectiveCamera).projectionMatrix.elements;
    const halfH = pm[5] ? dist / pm[5] : dist * 0.7;
    gazeField.scale.setScalar(Math.max(0.6, halfH * 1.15));
  }

  // laser mode
  processLaser(dt);
  laserLevel = smooth(laserLevel, settings.laser && laserCameraReady() ? 1 : 0, dt, settings.calm ? 0.25 : 0.7);
  const laserVisible = laserLevel > 0.004 && (laserDet.tracks.length > 0 || laserQuad.visible);
  if (laserLevel > 0.004) {
    drawLaserOverlay();
    placeLaserQuad();
    laserQuad.visible = true;
    (laserQuad.material as THREE.MeshBasicMaterial).opacity = 1;
  } else laserQuad.visible = false;
  void laserVisible;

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
    pattern: settings.pattern, patternLevel, gazeLevel, weights: { ...weights }, dominant: dominantPattern(),
    clock: { musicClock, beatPhase, beatPeriod, energy, swell, huePhase }, effIntensity: settings.intensity * calmFade,
    audio: { kind: audio.kind, status: audio.status, bands: { ...audio.bands } },
    camera: cam.state, surfaceMode, sessionMode, fps, panelOnWrist, warpWanted,
    laser: { on: settings.laser, level: laserLevel, sens: settings.laserSens, unavailable: laserUnavailable, note: laserNote,
      blobs: laserDet.lastDetectCount, tracks: laserDet.tracks.map((t) => ({ x: t.x, y: t.y, r: t.r, g: t.g, b: t.b, presence: t.presence, bloom: t.bloom, trail: t.trail.length })),
      activity: laserDet.activity },
    planes: planes.size, meshes: meshes.size, presenting: renderer.xr.isPresenting,
  }),
  setIntensity, setCalm, toggleFx, setPattern, startCamera, startMic, setLaserMode, stepLaserSens,
  useCameraStream: async (stream: MediaStream) => {
    // test hook: feed a fake camera stream through the same path
    const video = document.createElement('video');
    video.muted = true; video.playsInline = true; video.srcObject = stream;
    await video.play();
    cam.stream = stream; cam.video = video;
    const tex = new THREE.VideoTexture(video);
    cam.rtA = new THREE.WebGLRenderTarget(640, 480);
    cam.rtB = new THREE.WebGLRenderTarget(640, 480);
    cam.mat = new THREE.ShaderMaterial({
      vertexShader: CAM_VERT, fragmentShader: CAM_FRAG,
      uniforms: { uVideo: { value: tex }, uPrev: { value: cam.rtA.texture }, uTime: U.uTime, uSwell: U.uSwell, uHue: U.uHue, uIntensity: U.uIntensity,
        uBreathe: U.uBreathe, uColorOn: U.uColorOn, uTrailsOn: { value: 1 }, uBass: U.uBass, uAspect: { value: 1 } },
      depthTest: false, depthWrite: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), cam.mat);
    quad.frustumCulled = false; quad.renderOrder = -10;
    camera.add(quad); cam.quad = quad;
    if (cam.copyScene.children.length === 0) cam.copyScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ map: null, depthTest: false })));
    cam.state = 'on'; laserUnavailable = false;
    return true;
  },
  laserCanvas: () => laserOut.toDataURL(),
  setPanelVisible: (v: boolean) => { panelHidden = !v; },
  drawPanelCanvas: () => panelCanvas.toDataURL(),
  panelButtons: () => buttons.map(({ id, x, y, w, h }) => ({ id, x, y, w, h })),
  pressPanel: (id: string) => { const b = buttons.find((x) => x.id === id); if (b && accepted) b.act(); drawPanel(); },
  playlist: () => ({ count: audio.tracks.length, index: audio.trackIndex, title: audio.currentTrack?.title || '', playing: audio.playing,
    src: audio.playlistElement?.currentSrc || audio.playlistElement?.src || '', time: audio.playlistElement?.currentTime || 0,
    paused: audio.playlistElement ? audio.playlistElement.paused : true, duration: audio.playlistElement?.duration || 0 }),
  seekPlaylistEnd: () => { const el = audio.playlistElement; if (el && Number.isFinite(el.duration)) el.currentTime = Math.max(0, el.duration - 0.4); },
  connectTestNode: (n: AudioNode) => audio.connectTestNode(n),
};
