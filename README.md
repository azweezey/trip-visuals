# trip visuals · Mesa Nights

Mixed-reality "trip visuals" for the **Meta Quest 3** in the Meta Quest Browser. No install, no sideloading.
Passthrough stays on. Your real room gets a slow breathing / rippling skin, slow hue-cycling color, light trails
from your hands and controllers, and drifting kaleidoscope / fractal patterns on walls and surfaces, all driven
by the built-in Mesa Nights playlist, or music from the mic or a song file you pick.

**Live:** https://azweezey.github.io/trip-visuals/

![QR code for the live URL](qr.png)

## How to try it
1. In the Quest Browser open https://azweezey.github.io/trip-visuals/
2. Read the photosensitivity warning and tap **I understand, start**.
3. Music: the **Mesa Nights** playlist is selected by default. Press **play**, or enter first and press **play** on the headset panel. You can also choose **use mic** (play music in the room) or **pick a song** (a local file, your own tracks only).
4. Tap **enter mixed reality**. Look around your room.
5. Use the control panel that floats low in front of you. **CALM** fades everything back to plain passthrough in about a second.

## Controls
The 2D page and the in-headset panel have the same controls.

| control | what it does |
|---|---|
| intensity slider (− / + in XR) | strength of all effects, starts at 25% |
| **CALM** | one tap fades every effect to plain passthrough in about 1 s; tap again to bring them back slowly |
| Mesa Nights / mic / file | audio source: built-in Mesa Nights playlist (default), microphone, or a local audio file (pause / play in XR once a song is loaded) |
| previous / play-pause / next | control the Mesa Nights playlist; the next song starts automatically when one ends, and the list starts over after the last song |
| breathe, color, trails, kaleido | toggle each effect |
| pattern | turns the form-constant patterns on or off |
| auto, spiral, tunnel, honeycomb, cobweb | pattern picker; auto slowly morphs through all of them |
| gaze field | optional soft, low-opacity pattern field around where you look (off by default) |
| panel: front / wrist | XR only: keep the panel floating low in front, or put it on your left wrist |
| try camera warp | optional: asks for camera permission and warps the real camera image (see limits) |
| laser mode | off by default. Uses the camera to find bright, saturated, moving laser dots and beams, then draws glowing trails and soft form-constant blooms in the laser's own color. If the camera is denied or missing, this button is greyed out and everything else keeps working |
| laser − / + | laser sensitivity: low, medium or high (starts at medium) |

In XR, point a controller at the panel and pull the **trigger**, or **pinch** with your hand (ray or fingertip touch).

## Mesa Nights playlist
27 of Josh's own Mesa Nights songs. The files are listed in `public/audio/tracks.json`. Songs stream only after a tap on play, previous, next or Mesa Nights, and they are not precached by a service worker. Total audio size is about 84 MB.

1. 2AM in Your Headlights — `audio/2am-in-your-headlights.mp3`
2. 2AM in Your Passenger Seat (Edit) — `audio/2am-in-your-passenger-seat-edit.mp3`
3. 2AM on Your Side — `audio/2am-on-your-side.mp3`
4. Always Here Mama — `audio/always-here-mama.mp3`
5. Backyard Smoke Rings — `audio/backyard-smoke-rings.mp3`
6. Blood on Their Hands — `audio/blood-on-their-hands.mp3`
7. Blue Check Tears — `audio/blue-check-tears.mp3`
8. Don’t Check My Story — `audio/dont-check-my-story.mp3`
9. Floor Don’t Know — `audio/floor-dont-know.mp3`
10. Hands of My Mother — `audio/hands-of-my-mother.mp3`
11. Lillianna — `audio/lillianna.mp3`
12. Lowkey Only You (Remix) — `audio/lowkey-only-you-remix.mp3`
13. Midnight Clouds — `audio/midnight-clouds.mp3`
14. Passenger Princess — `audio/passenger-princess.mp3`
15. Pretty in Pieces — `audio/pretty-in-pieces.mp3`
16. Room Ghost — `audio/room-ghost.mp3`
17. Smoke and Smiles — `audio/smoke-and-smiles.mp3`
18. Two Cars Red Light — `audio/two-cars-red-light.mp3`
19. Unpack Her Bag — `audio/unpack-her-bag.mp3`
20. Velvet Echoes — `audio/velvet-echoes.mp3`
21. Barbie Is a Bitch — `audio/barbie-is-a-bitch.mp3`
22. Choosin' Arizona — `audio/choosin-arizona.mp3`
23. Desert Heat — `audio/desert-heat.mp3`
24. Monsoon Heat — `audio/monsoon-heat.mp3`
25. No Snow in Phoenix — `audio/no-snow-in-phoenix.mp3`
26. Say It Anyway — `audio/say-it-anyway.mp3`
27. Show Me on the Floor — `audio/show-me-on-the-floor.mp3`

## Form-constant patterns
Klüver's four form constants are drawn the Bressloff / Ermentrout–Cowan way: simple cortical patterns in log-polar
coordinates, mapped back through the inverse complex-log (retina to V1) map. Stripes become rings (tunnel), rays (funnel)
and spirals; rings plus rays make the cobweb; a hexagonal cortical lattice becomes a honeycomb whose cells grow outward.
Each pattern is centred on a point that slowly wanders across its surface, not on your eyes. Patterns drift with the music
and morph from one to the next over tens of seconds in auto mode.

- **spiral:** curved arms winding out from the wandering centre.
- **tunnel:** concentric rings around the centre (with faint rays, since tunnel/funnel is one constant).
- **honeycomb:** a lattice of cells that are small near the centre and larger farther out.
- **cobweb:** rings crossed by rays, like a spider web.
- **auto:** tunnel, funnel (rays), spiral, honeycomb and cobweb, about 16 s each, crossfading over about 6 s.

**Coupled effects:** breathing, hue shift, drift, pattern morph and trail length all follow one shared, smoothed music
clock (smoothed band energy plus a beat phase that eases toward detected beats), so they move together.

**Tracers:** hand and controller trails keep samples for about 3 s and fade with exponential decay, softer and longer than before.

The science, briefly:
1. Klüver (1926) described four recurring hallucination patterns: lattice/honeycomb, cobweb, tunnel/funnel and spiral ([Klüver, Mescal Visions and Eidetic Vision](https://doi.org/10.2307/1415187)).
2. Bressloff, Cowan, Golubitsky, Thomas and Wiener (2001) showed these patterns arise from stripes in V1 seen through the retino-cortical log map ([Phil. Trans. R. Soc. B 356:299](https://doi.org/10.1098/rstb.2000.0769)).
3. QRI's psychophysics work found visuals look more convincing when effects are coupled, and built tracer/trail effects with gradual decay ([QRI](https://qri.org/)).

## Laser mode
Off by default. Tap **laser mode** on the 2D page or the headset panel. If the camera is not already on, the browser asks for camera permission. Turning this on does **not** turn on the camera-warp picture, so passthrough stays visible and the laser effects are drawn on top.

The camera frame is shrunk to 160×120 and checked about 30 times a second. A pixel counts as a laser when it is bright, saturated, and different from the previous frame. Nearby pieces are merged, and the strongest blobs (up to 6) are tracked.

From each tracked laser:
- a long glowing trail follows the dot and fades with exponential decay (about 2.6 s);
- a soft form-constant bloom (rings, spokes and a slow spiral) grows where the beam is and fades in over about 1.4 s and out over about 3 s;
- trail and bloom color follow the detected laser color;
- detected laser activity adds a little to the shared music clock, so lasers and music move together.

If camera access is denied or unavailable, **laser mode** is greyed out with the note "laser mode needs the camera, which was not available". The rest of the app keeps working.

Safety: laser mode starts off. Detection is smoothed over time (presence rises over about 0.6 s and falls over about 1.2 s), so a strobing real laser does not become a virtual flash. Blooms fade in and out over more than a second. The laser overlay's luminance is capped at 0.42. **CALM** clears laser effects within about 1 s. The start screen and the laser controls say: keep laser beams above head height: lasers can hurt your eyes and the headset cameras.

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
- No forced camera movement. Unlit shaders, a handful of draw calls, small textures (768×850 panel, 640×480 camera feedback).

## Limits / known gaps
- Only a person in the Quest 3 can confirm passthrough, surface detection, hand input and the camera warp. Josh has tried camera warp on the Quest 3 and saw it turn on. Laser mode itself has not been confirmed in the headset yet.
- Whether the Quest 3 browser grants `mesh-detection` / `plane-detection` decides between mesh, planes and dome mode.
- Camera warp (layer b) is unaligned with the eyes and depends on camera permission on the headset.
- The built-in Mesa Nights playlist works entirely inside XR. An extra local audio file still has to be picked on the 2D page before entering XR (the XR panel can pause / play it).
- Quest 2 passthrough is grayscale; the app is designed for Quest 3 / 3S.

## What's next
- Josh tries it on the Quest 3 and reports: passthrough visible? surfaces covered? reacts to music? CALM works? camera warp?
- Tune alignment of the camera warp if the Quest grants camera access (per-eye offsets).
- Confirm playlist playback in the Quest 3 headset.
- Josh tries laser mode on the Quest 3 with a real laser show (beams above head height) and reports whether trails, blooms and colors follow the lasers, and whether CALM clears them.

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
- [three.js](https://threejs.org/) (MIT). Form-constant and tracer shaders were written for this app; no code was borrowed from liquid-shape-distortions, psychedelia-studio or ENTHEA. Plane handling follows the approach in three.js `XRPlanes` (MIT).
- Built from scratch for this app; no other third-party code. Mesa Nights songs are Josh's own music (Mesa Nights Productions); all rights reserved.
