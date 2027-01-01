// Shaders for trip visuals. All animation is slow by construction: time comes in pre-scaled,
// and brightness is capped in the fragment shaders. Written for this app; no third-party shader code.

export const NOISE = /* glsl */`
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
vec3 pal(float t) { return 0.5 + 0.5 * cos(6.28318 * (t + vec3(0.0, 0.33, 0.67))); }
`;

// Klüver form constants via the retino-cortical (complex-log) map, after Bressloff et al. 2001.
// A point on the surface is written relative to a slowly wandering centre as z = r * e^(i*theta).
// Its cortical coordinate is w = log(z) = (log r, theta). Simple "cortical" patterns drawn in w and
// read back on the surface become the classic shapes:
//   stripes along theta  -> rings   (tunnel)
//   stripes along log r  -> rays    (funnel)
//   oblique stripes      -> spirals
//   rings + rays         -> cobweb
//   hexagonal lattice    -> honeycomb (cells grow with distance from the centre)
export const FORM = /* glsl */`
uniform float uDrift;     // shared music clock: pattern drift
uniform float uSwell;     // shared music clock: slow breathing swell, -1..1
uniform float uSpin;      // shared music clock: slow rotation
uniform float uPatternOn; // 0..1 smoothed pattern toggle
uniform float uWTunnel;
uniform float uWFunnel;
uniform float uWSpiral;
uniform float uWHoney;
uniform float uWCobweb;

float softLine(float v) { return smoothstep(0.05, 0.95, 0.5 + 0.5 * v); }

float formConstants(vec2 p, vec2 centre) {
  vec2 d = p - centre;
  float r = length(d);
  float th = atan(d.y, d.x) + uSpin;
  float lr = log(max(r, 0.025));
  float breathe = 0.10 * uSwell;            // tiny scale breathing, well under 1 Hz
  float kR = 5.2 * (1.0 + breathe);         // ring frequency in log r
  float nA = 10.0;                          // number of rays

  float rings = cos(kR * lr - uDrift * 1.1);
  float rays = cos(nA * th);
  float spiral = cos(kR * 0.8 * lr + 3.0 * th - uDrift * 1.0);
  float tunnel = softLine(rings);
  float funnel = softLine(rays);
  float spir = softLine(spiral);
  // cobweb: rings crossed with rays
  float cob = max(softLine(rings) * 0.85, softLine(rays) * 0.85);
  cob = mix(cob, 1.0, softLine(rings) * softLine(rays) * 0.3);

  // hexagonal lattice in cortical coordinates (sum of three plane waves 120 degrees apart)
  vec2 w = vec2(lr, th) * 6.0;
  float hex = cos(w.x) + cos(-0.5 * w.x + 0.8660254 * w.y) + cos(-0.5 * w.x - 0.8660254 * w.y);
  // hex ranges -1.5..3; cell walls are where the sum is low
  float honey = 1.0 - smoothstep(-1.35, -0.95, hex + 0.12 * sin(uDrift * 0.5));

  float v = tunnel * uWTunnel + funnel * uWFunnel + spir * uWSpiral + honey * uWHoney + cob * uWCobweb;
  // fade the very centre where log r runs to -infinity
  v *= smoothstep(0.0, 0.06, r);
  return v;
}
`;

// Skin laid over detected planes / room mesh: breathing + rippling displacement, hue-cycling tint,
// kaleidoscope pattern and form constants drifting across the surface.
export const SKIN_VERT = /* glsl */`
uniform float uTime;      // shared music clock
uniform float uBreathe;   // 0..1 amount (toggle * intensity * calm fade * audio swell)
uniform float uBass;
uniform float uSwell;
varying vec2 vUv;
varying vec3 vLocal;
varying vec3 vN;
varying float vWave;
${NOISE}
void main() {
  vUv = uv;
  vec3 p = position;
  // breathe: slow swell along the surface normal (~0.1 Hz), plus gentle ripples
  float breathe = uSwell;
  float ripple = sin(length(p.xy) * 3.0 - uTime * 1.1) * 0.5 + noise(p.xy * 0.8 + uTime * 0.15) - 0.5;
  float amp = uBreathe * (0.025 + 0.05 * uBass);
  float d = (breathe * 0.6 + ripple * 0.6) * amp;
  p += normal * d;
  vWave = d / max(amp, 0.0001);
  vLocal = p;
  vN = normal;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`;

export const SKIN_FRAG = /* glsl */`
uniform float uTime;
uniform float uHue;       // slow hue clock
uniform float uIntensity; // effective intensity after calm fade
uniform float uColorOn;
uniform float uKaleidoOn;
uniform float uBass;
uniform float uMid;
uniform float uHigh;
uniform float uEdgeFade;  // 1 for planes (fade edges), 0 for mesh
uniform vec3 uCentre;     // slow-wandering pattern centre (object space)
varying vec2 vUv;
varying vec3 vLocal;
varying vec3 vN;
varying float vWave;
${NOISE}
${FORM}
void main() {
  // surface coordinates: planes lie in XZ (normal +Y); room mesh triangles pick the two axes across the normal
  vec3 an = abs(vN);
  vec2 p = vLocal.xz;
  vec2 ctr = uCentre.xz;
  if (uEdgeFade < 0.5) {
    if (an.y >= an.x && an.y >= an.z) { p = vLocal.xz; ctr = uCentre.xz; }
    else if (an.x >= an.z) { p = vLocal.zy; ctr = uCentre.zy; }
    else { p = vLocal.xy; ctr = uCentre.xy; }
  }
  // kaleidoscope fold
  float a = atan(p.y, p.x) + uTime * 0.05;
  float r = length(p);
  float seg = 6.28318 / 8.0;
  a = mod(a, seg);
  a = abs(a - seg * 0.5);
  vec2 k = vec2(cos(a), sin(a)) * r;
  // drifting soft layers (two octaves, cheap)
  vec2 q = k * 1.6 + vec2(uTime * 0.07, -uTime * 0.05);
  float f = 0.5 * noise(q) + 0.25 * noise(q * 2.03 + vec2(1.7, 9.2) + uTime * 0.03);
  f = f / 0.75;
  float pattern = smoothstep(0.35, 0.75, f + 0.12 * uMid);
  float form = formConstants(p, ctr) * uPatternOn;

  vec3 tint = pal(uHue + f * 0.35 + r * 0.08 + form * 0.12);
  vec3 base = mix(vec3(0.75, 0.7, 0.95), tint, uColorOn);
  float shape = max(pattern * uKaleidoOn, form);
  vec3 col = mix(base * 0.55, base, shape + (1.0 - max(uKaleidoOn, uPatternOn)) * 0.5);
  col += 0.10 * uHigh * shape;
  float alpha = uIntensity * (0.10 + 0.22 * pattern * uKaleidoOn + 0.26 * form + 0.10 * uBass + 0.05 * vWave);
  if (uEdgeFade > 0.5) {
    vec2 e = min(vUv, 1.0 - vUv);
    alpha *= smoothstep(0.0, 0.08, min(e.x, e.y));
  }
  alpha = clamp(alpha, 0.0, 0.42 * max(uIntensity, 0.05) + 0.02);
  gl_FragColor = vec4(col * alpha, alpha); // premultiplied-style additive
}
`;

// Fallback dome when no planes / mesh are available: soft drifting effects all around.
export const DOME_VERT = /* glsl */`
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;
export const DOME_FRAG = /* glsl */`
uniform float uTime;
uniform float uHue;
uniform float uIntensity;
uniform float uColorOn;
uniform float uKaleidoOn;
uniform float uBreathe;
uniform float uBass;
uniform float uMid;
uniform float uHigh;
uniform vec2 uDomeCentre; // wandering centre in dome angles
varying vec3 vDir;
${NOISE}
${FORM}
void main() {
  vec3 d = normalize(vDir);
  float a = atan(d.z, d.x) + uTime * 0.04;
  float seg = 6.28318 / 10.0;
  a = mod(a, seg); a = abs(a - seg * 0.5);
  float y = d.y + 0.03 * uBreathe * uSwell;
  vec2 k = vec2(cos(a), sin(a)) * (1.0 + y);
  vec2 q = k * 2.2 + vec2(uTime * 0.06, y * 1.5);
  float f = (0.5 * noise(q) + 0.25 * noise(q * 2.1 + vec2(3.1, 1.3) - uTime * 0.025)) / 0.75;
  float pattern = smoothstep(0.38, 0.72, f + 0.1 * uMid);
  // form constants on the dome, in an azimuth/elevation chart around the wandering centre
  vec2 chart = vec2(atan(d.x, -d.z), asin(clamp(d.y, -1.0, 1.0))) * 1.6;
  float form = formConstants(chart, uDomeCentre) * uPatternOn;
  vec3 tint = pal(uHue + f * 0.4 + y * 0.2 + form * 0.12);
  vec3 col = mix(vec3(0.7, 0.65, 0.95), tint, uColorOn);
  float shape = max(pattern * uKaleidoOn, form);
  col = mix(col * 0.7, col, shape + (1.0 - max(uKaleidoOn, uPatternOn)) * 0.3);
  float alpha = uIntensity * (0.05 + 0.2 * pattern * uKaleidoOn + 0.24 * form + 0.06 * uBass + 0.03 * uHigh);
  alpha = clamp(alpha, 0.0, 0.34);
  gl_FragColor = vec4(col * alpha, alpha);
}
`;

// Optional soft gaze field: a low-opacity disc of form constants around the gaze direction,
// its centre wandering slowly around the gaze point. Drawn on top, depth test off.
export const GAZE_VERT = /* glsl */`
varying vec2 vP;
void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;
export const GAZE_FRAG = /* glsl */`
uniform float uHue;
uniform float uIntensity;
uniform float uColorOn;
uniform vec2 uGazeCentre;
varying vec2 vP;
${NOISE}
${FORM}
void main() {
  float rr = length(vP);
  float disc = 1.0 - smoothstep(0.35, 1.0, rr);
  float form = formConstants(vP * 1.3, uGazeCentre);
  vec3 tint = pal(uHue + form * 0.15 + rr * 0.1);
  vec3 col = mix(vec3(0.8, 0.75, 1.0), tint, uColorOn);
  float alpha = clamp(uIntensity * uPatternOn * disc * (0.04 + 0.16 * form), 0.0, 0.16);
  gl_FragColor = vec4(col * alpha, alpha);
}
`;

// Light trails: ribbon following hands / controllers. Brightness decays exponentially with the
// sample's age in seconds (QRI-style tracers), softer and longer than before.
export const TRAIL_VERT = /* glsl */`
attribute float aAge;   // seconds since this sample was laid down
attribute float aSide;
varying float vAge;
varying float vSide;
void main() {
  vAge = aAge; vSide = aSide;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;
export const TRAIL_FRAG = /* glsl */`
uniform float uHue;
uniform float uIntensity;
uniform float uColorOn;
uniform float uHigh;
uniform float uTrailTau;  // decay time constant, seconds (gently lengthened by the music clock)
varying float vAge;
varying float vSide;
${NOISE}
void main() {
  float fade = exp(-vAge / max(uTrailTau, 0.05));
  float soft = pow(1.0 - abs(vSide), 1.5);
  vec3 tint = pal(uHue + vAge * 0.12);
  vec3 col = mix(vec3(0.85, 0.8, 1.0), tint, uColorOn);
  float alpha = clamp(uIntensity * fade * soft * (0.42 + 0.18 * uHigh), 0.0, 0.45);
  gl_FragColor = vec4(col * alpha, alpha);
}
`;

// Optional camera warp (layer b): the passthrough camera image, warped, hue-shifted, with trails.
export const CAM_VERT = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;
export const CAM_FRAG = /* glsl */`
uniform sampler2D uVideo;
uniform sampler2D uPrev;
uniform float uTime;
uniform float uSwell;
uniform float uHue;
uniform float uIntensity;
uniform float uBreathe;
uniform float uColorOn;
uniform float uTrailsOn;
uniform float uBass;
uniform float uAspect;
varying vec2 vUv;
${NOISE}
vec3 hueRotate(vec3 c, float h) {
  const vec3 k = vec3(0.57735);
  float cs = cos(h), sn = sin(h);
  return c * cs + cross(k, c) * sn + k * dot(k, c) * (1.0 - cs);
}
void main() {
  vec2 uv = vUv;
  vec2 c = uv - 0.5;
  // slow breathing zoom + ripple, from the shared music clock
  float breathe = 1.0 + uBreathe * (0.025 + 0.03 * uBass) * uSwell;
  c /= breathe;
  float r = length(c);
  c += normalize(c + 1e-4) * uBreathe * 0.012 * sin(r * 22.0 - uTime * 1.2);
  c += uBreathe * 0.006 * vec2(noise(uv * 3.0 + uTime * 0.1) - 0.5, noise(uv * 3.0 - uTime * 0.1 + 5.0) - 0.5);
  vec2 suv = clamp(c + 0.5, 0.001, 0.999);
  vec3 col = texture2D(uVideo, suv).rgb;
  col = mix(col, hueRotate(col, uHue * 6.28318 * uColorOn), uIntensity);
  vec3 prev = texture2D(uPrev, vUv).rgb;
  // trails: keep brighter of current and slightly decayed previous frame
  vec3 trail = max(col, prev * 0.94);
  col = mix(col, trail, uTrailsOn * uIntensity);
  gl_FragColor = vec4(col, 1.0);
}
`;
