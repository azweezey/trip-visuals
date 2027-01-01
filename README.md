# trip visuals · Mesa Nights

Mixed-reality "trip visuals" for the **Meta Quest 3** in the Meta Quest Browser. No install, no sideloading.
Passthrough stays on. Your real room gets a slow breathing / rippling skin, slow hue-cycling color, light trails
from your hands and controllers, and drifting kaleidoscope / fractal patterns on walls and surfaces, all driven
by music from the mic or a song file you pick.

**Live:** https://azweezey.github.io/trip-visuals/

![QR code for the live URL](qr.png)

## How to try it
1. In the Quest Browser open https://azweezey.github.io/trip-visuals/
2. Read the photosensitivity warning and tap **I understand, start**.
3. Pick music: **use mic** (play music in the room) or **pick a song** (a local file, your own tracks only).
4. Tap **enter mixed reality**. Look around your room.
5. Use the control panel that floats low in front of you. **CALM** fades everything back to plain passthrough in about a second.

## Controls
The 2D page and the in-headset panel have the same controls.

| control | what it does |
|---|---|
| intensity slider (− / + in XR) | strength of all effects, starts at 25% |
| **CALM** | one tap fades every effect to plain passthrough in about 1 s; tap again to bring them back slowly |
| mic / song | audio source: microphone, or a local audio file (pause / play in XR once a song is loaded) |
| breathe, color, trails, kaleido | toggle each effect |
| panel: front / wrist | XR only: keep the panel floating low in front, or put it on your left wrist |
| try camera warp | optional: asks for camera permission and warps the real camera image (see limits) |

In XR, point a controller at the panel and pull the **trigger**, or **pinch** with your hand (ray or fingertip touch).

## How the visuals work
- **Layer (a), always on:** translucent shader skins over detected room surfaces. It uses the `mesh-detection` room mesh
  if the Quest provides it, otherwise `plane-detection` planes (walls, floor, table, etc.). The skin is displaced
  slowly (breathing ~0.1 Hz plus gentle ripples), tinted with a very slow hue cycle, and shows a drifting
  kaleidoscope / noise-fractal pattern. Light-trail ribbons follow controllers and wrists. If no planes or mesh are
  available it falls back to a soft dome of effects around you ("dome mode" on the panel).
- **Layer (b), optional camera warp:** WebXR `camera-access` (raw camera access) is **not** supported by the Quest
  Browser (sessions requesting it are rejected). The Quest Browser can expose the passthrough cameras through
  `getUserMedia` on recent Horizon OS, though Meta has an open investigation about the camera permission prompt not
  appearing on some builds. So "try camera warp" asks for the camera with `getUserMedia`, draws the camera image on a
  view-filling quad with breathing zoom, ripple, hue shift and frame-feedback trails, and falls back to layer (a) if
  the camera is denied or missing. The camera image is **not pose-aligned or per-eye**, so it may look offset or flat
  compared with the real passthrough. It is off by default.

## Safety and comfort
- Photosensitivity warning on the start screen, with an "I understand, start" button.
- No strobing or flashing: audio bands are smoothed (about 120 ms attack, 400 ms release), beat energy decays over ~0.45 s,
  hue cycles over roughly a minute, breathing is ~0.1 Hz, and overlay opacity is capped (≤ ~0.45).
- Intensity starts at 25%. CALM fades to plain passthrough within about a second.
- No forced camera movement. Unlit shaders, a handful of draw calls, small textures (768×512 panel, 640×480 camera feedback).

## Limits / known gaps
- Only a person in the Quest 3 can confirm passthrough, surface detection, hand input and the camera warp. Not yet headset-tested.
- Whether the Quest 3 browser grants `mesh-detection` / `plane-detection` decides between mesh, planes and dome mode.
- Camera warp (layer b) is unaligned with the eyes and depends on camera permission on the headset.
- Songs can only be picked on the 2D page before entering XR (the XR panel can pause / play it).
- Quest 2 passthrough is grayscale; the app is designed for Quest 3 / 3S.

## What's next
- Josh tries it on the Quest 3 and reports: passthrough visible? surfaces covered? reacts to music? CALM works? camera warp?
- Tune alignment of the camera warp if the Quest grants camera access (per-eye offsets).
- Let the XR panel open the song picker directly if the Quest Browser allows it.

## Develop
```
npm install
npm run build        # outputs dist-local/ with base /trip-visuals/
npm run preview      # http://127.0.0.1:4386/trip-visuals/
npm run verify       # headless Chrome checks (local or pass a URL)
node scripts/verify.mjs https://azweezey.github.io/trip-visuals/ live
```
Deploy: push the contents of `dist-local/` to the `gh-pages` branch.

## Credits
- [three.js](https://threejs.org/) (MIT). Plane handling follows the approach in three.js `XRPlanes` (MIT).
- Built from scratch for this app; no other third-party code. No audio is bundled.
