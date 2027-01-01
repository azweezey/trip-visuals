// Shaders for trip visuals. All animation is slow by construction: time comes in pre-scaled,
// and brightness is capped in the fragment shaders.

export const NOISE = /* glsl */`
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
vec3 pal(float t) { return 0.5 + 0.5 * cos(6.28318 * (t + vec3(0.0, 0.33, 0.67))); }
`;

// Skin laid over detected planes / room mesh: breathing + rippling displacement, hue-cycling tint,
// kaleidoscope / fractal pattern drifting across the surface.
export const SKIN_VERT = /* glsl */`
uniform float uTime;      // slow clock
uniform float uBreathe;   // 0..1 amount (toggle * intensity * calm fade * audio swell)
uniform float uBass;
varying vec2 vUv;
varying vec3 vLocal;
varying float vWave;
void main() {
  vUv = uv;
  vec3 p = position;
  // breathe: slow swell along the surface normal (~0.1 Hz), plus gentle ripples
  float breathe = sin(uTime * 0.65 + p.x * 0.4 + p.y * 0.3);
  float ripple = sin(length(p.xy) * 3.0 - uTime * 1.1) * 0.5 + noise(p.xy * 0.8 + uTime * 0.15) - 0.5;
  float amp = uBreathe * (0.025 + 0.05 * uBass);
  float d = (breathe * 0.6 + ripple * 0.6) * amp;
  p += normal * d;
  vWave = d / max(amp, 0.0001);
  vLocal = p;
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
varying vec2 vUv;
varying vec3 vLocal;
varying float vWave;
${NOISE}
void main() {
  vec2 p = vLocal.xy;
  // kaleidoscope fold
  float a = atan(p.y, p.x) + uTime * 0.05;
  float r = length(p);
  float seg = 6.28318 / 8.0;
  a = mod(a, seg);
  a = abs(a - seg * 0.5);
  vec2 k = vec2(cos(a), sin(a)) * r;
  // drifting fractal-ish layers
  float f = 0.0;
  vec2 q = k * 1.6 + vec2(uTime * 0.07, -uTime * 0.05);
  float amp = 0.5;
  for (int i = 0; i < 4; i++) {
    f += amp * noise(q);
    q = q * 2.03 + vec2(1.7, 9.2) + uTime * 0.03;
    amp *= 0.5;
  }
  float pattern = smoothstep(0.35, 0.75, f + 0.12 * uMid);
  vec3 tint = pal(uHue + f * 0.35 + r * 0.08);
  vec3 base = mix(vec3(0.75, 0.7, 0.95), tint, uColorOn);
  vec3 col = mix(base * 0.55, base, pattern * uKaleidoOn + (1.0 - uKaleidoOn) * 0.5);
  col += 0.12 * uHigh * uKaleidoOn;
  float alpha = uIntensity * (0.10 + 0.22 * pattern * uKaleidoOn + 0.10 * uBass + 0.05 * vWave);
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
varying vec3 vDir;
${NOISE}
void main() {
  vec3 d = normalize(vDir);
  float a = atan(d.z, d.x) + uTime * 0.04;
  float seg = 6.28318 / 10.0;
  a = mod(a, seg); a = abs(a - seg * 0.5);
  float y = d.y + 0.03 * uBreathe * sin(uTime * 0.6);
  vec2 k = vec2(cos(a), sin(a)) * (1.0 + y);
  float f = 0.0; float amp = 0.5;
  vec2 q = k * 2.2 + vec2(uTime * 0.06, y * 1.5);
  for (int i = 0; i < 4; i++) { f += amp * noise(q); q = q * 2.1 + vec2(3.1, 1.3) - uTime * 0.025; amp *= 0.5; }
  float pattern = smoothstep(0.38, 0.72, f + 0.1 * uMid);
  vec3 tint = pal(uHue + f * 0.4 + y * 0.2);
  vec3 col = mix(vec3(0.7, 0.65, 0.95), tint, uColorOn);
  float alpha = uIntensity * (0.05 + 0.2 * pattern * uKaleidoOn + 0.06 * uBass + 0.03 * uHigh);
  alpha = clamp(alpha, 0.0, 0.34);
  gl_FragColor = vec4(col * alpha, alpha);
}
`;

// Light trails: ribbon following hands / controllers, fading with age.
export const TRAIL_VERT = /* glsl */`
attribute float aAge;   // 0 = newest, 1 = oldest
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
varying float vAge;
varying float vSide;
${NOISE}
void main() {
  float fade = pow(1.0 - vAge, 1.6);
  float soft = 1.0 - abs(vSide);
  vec3 tint = pal(uHue + vAge * 0.25);
  vec3 col = mix(vec3(0.85, 0.8, 1.0), tint, uColorOn);
  float alpha = clamp(uIntensity * fade * soft * (0.55 + 0.25 * uHigh), 0.0, 0.6);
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
  // slow breathing zoom + ripple
  float breathe = 1.0 + uBreathe * (0.025 + 0.03 * uBass) * sin(uTime * 0.65);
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
