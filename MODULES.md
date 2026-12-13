# Blockshot modules

Static site, ES modules, no build step. Each lane owns its own files and talks to the others only through the shapes below.

| File | Owns | Notes |
|---|---|---|
| `index.html` | page shell, mount slots | slots below |
| `app.js` | DOM wiring only: inputs, sliders, status, shopping list, layer guide, export buttons | no heavy loops |
| `core.js` | palette, color matching, voxelize (pure, Node-testable) | |
| `nbt.js` | NBT writers, .litematic / .schem | |
| `mesh.js` | voxel model -> exposed-face mesh arrays (pure) | used by the worker and view3d |
| `pipeline.worker.js` | module Web Worker: match + voxelize + mesh | message shape below |
| `view3d.js` | three.js scene, framing, layer clipping, capture | API below |
| `share.js` | share clip (MP4 via WebCodecs + mp4-muxer, WebM fallback), PNG cards, share/download/copy | `mountShare(slot, { view, get })` |
| `config.js` | `SITE_URL`, the one place the site address lives | |
| `depth.js` | depth model load + run | API below |
| `live.js` | live webcam mirror: camera, per-frame depth + build, Freeze, Stop | API below |
| `cutout.js` | subject cutout model (SlimSAM, Apache-2.0), auto prompt + tap to pick, masked crop | API below |
| `modes.js` | build modes besides Statue/Relief: mural, ground mosaic, map art (pure) | API below |
| `mapart.js` | map art: map-color quantize, staircase heights, exact map preview bytes, grid-aligned Java datapack (pure) | API below |
| `mapcolors.js` | GENERATED map color of every palette block + map shades, from the game's code (`tools/mapcolors/build.sh`) | |

## Mount slots (index.html)

Each is a `<div>` with `display:contents`, so it adds no box and no gap; render your own markup into it with `append`.

- `#slot-input` – photo drop zone and sample button
- `#slot-controls` – sliders, palette, solid back
- `#slot-export` – download buttons and their note
- `#slot-share` – empty; share lane (end of the left column)
- `#slot-gallery` – empty; between the main view and the panels below
- `#slot-below` – shopping list + layer guide section

## Voxel model

`{ sx, sy, sz, grid: Int16Array, total, counts: Map<blockIndex, n>, lie?: true }`, `grid[(y*sz + z)*sx + x]`, `-1` = air. Front faces +Z (south).
`lie` (ground mosaic, map art): the build lies on the ground; view3d frames it from above.

## Worker messages (`pipeline.worker.js`)

Request (main -> worker):
```
{ id, rgba: Uint8ClampedArray w*h*4, w, h,
  depth: { data: Float32Array (bigger = nearer), w, h, ver } | null,   // raw model output; ver changes per photo
  alpha?: Uint8Array w*h,   // optional cutout mask; default = rgba alpha
  opts: { palette, dither (0..1), maxDepth (blocks), cut (0..1), solid,
          subject: 0 | maskVersion,   // non-zero: rgba is the cut-out subject (mask in rgba alpha), depth is cropped to it
          statue: bool,                // with subject: two-sided free-standing build; maxDepth/20 = thickness scale
          mode?: 'mural' | 'ground' | 'map', stair?: bool } }  // w10 build modes; map: rgba is the whole photo at 128*n x 128*m, depth null
```
Response (worker -> main): `{ id, model, mesh, ms: { model, mesh }, map }` or `{ id, error }`. `map` (map mode only): the bytes the in-game map will hold, `color*4 + shade`, index `x + z*w`.
`model.grid` and the `mesh` arrays are transferred. `mesh` is the output of `meshModel` (below).

Scheduling: `app.js` keeps at most one job in flight. Slider moves while a job runs only mark it dirty; when the reply lands the newest settings are sent. Replies for an older photo are dropped (`validFrom`).

Worker steps: mask (alpha >= 80 for a subject, else 128; specks dropped, pin holes filled) -> depth normalized inside the mask + 3x3 median + joint bilateral -> matchBlocks (exact, 32^3 Oklab candidate grid per palette) -> `voxelizeStatue` (subject + statue) or `voxelize` (relief) -> `removeIslands` (face+edge connected; keeps the biggest part and parts >= 12 blocks and 5% of it).
In statue mode `sz` is back + front thickness: z < center plane is the back half (darker matched colors), front faces still +Z.

## Mesh (`mesh.js`)

- `shadeTable(BLOCKS)` -> Float32Array of linear RGB per (block, face), Minecraft-style shade baked in, up faces use `block.top` when present (top 1.0, front/back 0.86, east/west 0.72, bottom 0.5).
- `meshModel(m, table)` -> `{ pos, col, uv, idx, layerEnd }`. Only faces next to air. Faces are written layer by layer, so `layerEnd[y]` (index count) is where layer y ends.
- `capFaces(m, top, table)` -> the top faces of layer `top` that a block above would hide; shown when the view is cut at `top`.

## view3d.js

`const view = createView(el)`
- `view.setModel(m, mesh?)` – show a model; meshes on the main thread if `mesh` is not given.
- `view.setLayer(n)` – show layers 1..n (draw range + cap; no re-mesh).
- `view.frame()` – put the camera in front of the build. `view.resetFraming()` – re-frame on the next model (new photo).
- `view.capture({ width, height, fps, seconds, path, background?, onFrame })` – renders a camera path at a fixed size, frame by frame, on its own hidden canvas (the live view just freezes), then restores the user's layer. `path(k, i, n) -> { angle, layer, zoom? }` gives the camera angle in radians from straight-on front, the share of layers shown (0..1, 0 = none) and an optional zoom (>1 = closer) per frame, `k = i/(n-1)`. `background` (CSS color) replaces the sky for this capture only. `onFrame(canvas, i, n)` is awaited after each render (draw it, make a `VideoFrame`, etc.; read the canvas before your first `await`).
- `view.hold(async fn)` – freezes the build while `fn` runs (several captures in a row): `setModel`/`setLayer` calls meanwhile are kept and applied when the last hold ends. `capture` holds on its own.
- `view.stream(fps)` – `canvas.captureStream(fps)` of the live view.
- `view.onFrame(fn)` – called after every live render with the canvas; returns an unsubscribe function.
- `view.renderer` – the `THREE.WebGLRenderer` (`view.renderer.domElement` is the canvas).

## depth.js

- `ensure(progress?)` – load the model once (WebGPU fp16, else WASM q8). `progress(loadedBytes, totalBytes)`.
- `preloadWhenIdle(progress?)` – start `ensure` when the visitor is idle (for a lazy policy; boot still loads at once today).
- `estimate(url)` -> `{ data, w, h }`. If inference fails on WebGPU, rebuilds on WASM q8 and retries once.

## live.js

`mountLive({ slot, view, useImage, rebuild, status, live })` adds the "Live mirror" button to `slot` and returns `{ start, stop, freeze, stats, tune, gpu, running }` (test handle `window.blockshotLive`). Mounted by the one marked block at the end of `app.js`; while `live.on` is true, `app.js` does not apply its own builds to the view, and Stop calls `rebuild()`.
- Per video frame (`requestVideoFrameCallback`, else rAF): mirrored frame -> depth at 252 wide (steps down to 182/126 if slow) -> EMA -> its own `pipeline.worker.js` instance at 64 blocks wide. A busy stage skips frames; nothing queues.
- Depth calls `(await ensure()).model({ pixel_values })` directly (the pipeline object `ensure()` resolves to). If that shape is missing or throws, it falls back to `estimate(canvas)`.
- Freeze: 3-2-1 countdown, full-resolution mirrored frame -> `useImage(blobURL)` (the normal photo flow). Stop/Freeze stop every camera track and terminate the worker.
- `?livetest` replaces the camera with a moving canvas stream (`?livetest=<image url>` animates that image).
## cutout.js

- `ensure(progress?)` – load SlimSAM once (WebGPU fp16, else WASM q8). Freed after 60 s idle (`release()`); `depth.js` frees its model after 90 s idle the same way.
- `auto(url, depth)` -> `{ found, mask, cov, score, all }`. Candidates: centre point and a point in the near-depth blob (with and without corner negatives), 3 masks each; ranked by SAM score + depth contrast - frame-edge touch - ground-likeness. `found` = 5–85% of the frame, score > 0.55, depth contrast >= 0.1.
- `pick(url, nx, ny, depth)` -> `{ mask }` for a tap (reuses the photo's embedding).
- `cutImage(img, mask)` -> `{ canvas, box }` photo cropped to the mask box with the mask as alpha. `cropDepth(depth, box, ver)`.

## Timing

Each applied build records `performance.measure('blockshot:build', { detail: { model, mesh, main, tris } })` (worker ms for model and mesh, main-thread ms to apply).

## modes.js / mapart.js

- `buildMode(mode, { rgba, keep, w, h, opts })` -> `{ model, map? }`. Mural = relief with no depth (sz 1); ground = the mural laid flat (image top = north), only blocks whose top looks like their side; map = `buildMapArt`.
- `buildMapArt(rgba, w, h, { palette, stair, dither, maxRun })` -> `{ model, map, maxHeight }`. Model z = 0 is a reference row north of the picture (the map reads it for the first row's shade); picture rows are z 1..h; one block per column. Flat: NORMAL shade only. Staircase: heights from the shades (higher than north = HIGH, level = NORMAL, lower = LOW), runs capped at `maxRun` (40) so the build stays under 42 tall.
- `mapPixels(map)` -> RGBA of exactly what the map shows. `mapDatapack(model)` -> Java datapack zip whose `/function blockshot:<slug>` snaps to the 128-block map grid the runner stands in (x, z = -64 + 128k) and places the art there at feet height, no rotation. `mapInfo(model)` -> file name, command, steps.
- Map colors are Java 26.3's (proven in game, `test/game-modes.sh`); Bedrock maps are not covered.

## song.js / redstone.js / export-redstone.js / song-ui.js (w13: song -> note-block machine)

- `song.js` (pure): `parseMidi(bytes)` -> `{ notes: [{ t, dur, pitch, vel, ch, prog, track }] }` (own parser: format 0/1, running status, tempo map); `writeMidi({ bpm, tracks })`; `arrange(notes)` -> `{ events: [{ tick, notes: [{ inst, note, pitch }] }], speed, seconds, cut, dropped, folded }`: tempo fitted to the 0.1 s repeater grid, instrument by GM program (each track moved by whole octaves into its instrument's 2-octave range), drums on channel 10, at most 3 notes a step, at most 90 s. `INSTRUMENTS` (instrument -> base pitch, block under it; proven in game), `EXAMPLES` (public-domain songs written note by note).
- `redstone.js` (pure): `layoutMachine(arrange(...), { title })` -> machine `{ sx, sy:3, sz, grid (index into blocks, -1 air), blocks: [{ java:{name,props}, bedrock:{name,states}, item, kind }], notes, start, button, sign, path, ticks, late, dropped, cut }`. Dust-free: a snake of repeaters and solid "hub" blocks 1 above the ground, rows 4 apart; each step's hub powers up to 2 side note blocks + 1 on top; corners are solid; button on the start block, sign in front. Footprint <= 64 x 64. `viewModel(m)` (palette grid for view3d, `lie`), `machineMesh(m)` (thin repeaters/button/sign), `materials(m)`.
- `export-redstone.js`: `exportMachineDatapack`, `exportMachineMcpack` (Bedrock note pitch in a `Music` block entity, states turned per facing), `machineLitematic`, `machineSchem`, `machineInfo` (steps). Same dispatcher/placement as photo builds.
- `song-ui.js`: `mountSong({ slot })` renders the "Song -> note blocks" section into `#slot-song` (its own view3d instance); audio is transcribed with Spotify Basic Pitch (Apache-2.0 code + weights) loaded from jsDelivr only when an audio file is dropped. Test handle `window.blockshotSong`.
- Tests: `node test/redstone.mjs` (parser, quantize, layout, an independent redstone simulation `test/redstone-sim.mjs`, planted faults); real game: `test/game-redstone-java.sh`, `test/game-redstone-bedrock.sh` (place 5 ways, check every block/state, press the real button twice, compare the notes played per tick with the .mid).
