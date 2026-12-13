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
| `share.js` | share clip (MP4 via WebCodecs + mp4-muxer, WebM fallback), PNG cards, share/download/copy | `mountShare(slot, { view, get })` -> `{ setReady(ok) }`; app.js turns share on only when the build on show has depth (or depth can't come) |
| `config.js` | `SITE_URL`, the one place the site address lives | |
| `depth.js` | depth model load + run | API below |
| `live.js` | live webcam mirror: camera, per-frame depth + build, Freeze, Stop | API below |
| `ingame.js` | "Get it into Minecraft": Java datapack and Bedrock .mcpack buttons, .mcstructure/.litematic/.schem under "More formats"; each saves its file and shows its install steps (exporters' `*Info().steps`) | `mountInGame({ slot, getModel })`, one line in app.js |
| `lock.js` | `lock(button, reason, on)`: a button is enabled only while no reason holds it (live, share busy, depth not ready, export busy) | use it instead of setting `.disabled` on a button another module may also switch off |
| `shapes.js` | half blocks: edge cells -> slabs and stairs (pure), shape codes, half-block ids per family, materials | API below |
| `cutout.js` | subject cutout model (SlimSAM, Apache-2.0), auto prompt + tap to pick, masked crop | API below |
| `modes.js` | build modes besides Statue/Relief: mural, ground mosaic, map art (pure) | API below |
| `mapart.js` | map art: map-color quantize, staircase heights, exact map preview bytes, grid-aligned Java datapack (pure) | API below |
| `save.js` | w17: the one download helper (`saveFile`); keeps the blob URL until the next save | `saveFile` |
| `gamever.js` | "My Minecraft" targets (Java 1.20 / 1.21 / 26.3+ / Bedrock): which blocks and half blocks a build may use, default + localStorage, data pack formats (pure) | API below |
| `depth.worker.js` | the depth model itself (transformers.js), off the main thread; only depth.js talks to it | |
| `mapcolors.js` | GENERATED map color of every palette block + map shades, from the game's code (`tools/mapcolors/build.sh`) | |

## Versioned module URLs (no build step)

`index.html` has one `VERSION` constant and a `MODULES` list. An inline script turns them into an import map (`./x.js` -> `./x.js?v=VERSION`) and loads `app.js?v=VERSION`, so every module a page loads, static or lazy, comes from one deploy.
- **Bump `VERSION` on every deploy** (any string that changes, e.g. the date plus a counter: `2026-12-13.2`).
- **A new module file goes into `MODULES`**, or it loads unversioned. `node test/versions.mjs` fails on any module reachable from app.js that is missing (run it before merging).
- Workers have no import map: `app.js`/`live.js` create the worker as `pipeline.worker.js` + their own `?v`, and the worker imports `core.js`/`mesh.js` with the same `?v` (dynamic imports, handler set first). Modules those import in turn (today `palette.js` via `core.js`) are fetched unversioned inside the worker; the versions test lists them. Host the site with `Cache-Control: no-cache` (revalidate) on `.js` and `index.html` so those stay fresh too.
- A tab opened before a deploy can still lazily fetch a newer file in dev; the safety net then says "Blockshot was just updated… Reload the page."
- **Releases (w5b-infra): `node tools/release.mjs` builds `dist/`**: `dist/index.html` (its `const RELEASE = false;` set to true) plus every file under `dist/r/<VERSION>/`. Every relative import, the workers' nested ones too, then stays inside one release by path, with no `?v`; old `r/<V>/` folders stay, so an open tab keeps working after a deploy. Headers, hosts and the measured cross-origin isolation numbers: `tools/HOSTING.md`. Keep the one `const RELEASE = false;` line in index.html.

The same inline script is the page-wide safety net: any uncaught error or rejection writes a plain message to `#status` (never stuck on "Loading…"). An error with `userMessage` (e.g. no WebGL, thrown by `createView`) shows that text.

## Mount slots (index.html)

Each is a `<div>` with `display:contents`, so it adds no box and no gap; render your own markup into it with `append`.

Page shape (w5c): a top switch `[name=topMode]` (photo | song; `body.song` while song) over one shared 3D view; under it the example strip (gallery.js, after `#view`), then `#actions` (`#getIt` "Get it into Minecraft", `#shareBtn`, `#hearBtn` in song mode), status and bar. The aside holds `#photoPanel` (Build-as, size chips `[name=size]` 24/64/96/160 driving `#w`, `details#fine` "Fine-tune" with the sliders) or `#songPanel`. Exports live in `<dialog id="sheet">` with `data-show` game | share | song.

- `#slot-input` – photo drop zone (inside `#photoPanel`)
- `#slot-controls` – Build-as, size chips, Fine-tune (sliders, palette, solid back)
- `#slot-export` – in the sheet's game section: "Get it into Minecraft" (ingame.js, prepended), then "Also" with `#guideRow` (printable guide, museum)
- `#slot-share` – in the sheet's share section (share.js)
- `#slot-song` – in `#songPanel`: song-ui.js controls; its downloads go to `#sheetSong`, its lists to `#songBelow`
- `#slot-below` – `#photoBelow` (shopping list + layer guide; the 2D layer view marks half blocks per quarter) and `#songBelow`

## Voxel model

`{ sx, sy, sz, grid: Int16Array, total, counts: Map<blockIndex, n>, lie?: true, shape?: Uint8Array }`, `grid[(y*sz + z)*sx + x]`, `-1` = air. Front faces +Z (south).
`lie` (ground mosaic, map art): the build lies on the ground; view3d frames it from above.
`shape` (optional, same index as grid; absent = every cell a full block): 0 full, 1 bottom slab, 2 top slab, 3.. stairs (`shapes.js` `decode`). A shaped cell's grid value is its base block (oak_planks for an oak stair); `counts` counts base blocks, `materials(m)` gives the real items (slab and stair ids). Code that copies or turns a model must carry `shape` (turn stairs with `rotateShape`). Only statue and relief builds are shaped; mural, ground and map art never are.

## Worker messages (`pipeline.worker.js`)

Request (main -> worker):
```
{ id, rgba: Uint8ClampedArray w*h*4, w, h,
  depth: { data: Float32Array (bigger = nearer), w, h, ver } | null,   // raw model output; ver changes per photo
  alpha?: Uint8Array w*h,   // optional cutout mask; default = rgba alpha
  opts: { palette, dither (0..1), maxDepth (blocks), cut (0..1), solid,
          subject: 0 | maskVersion,   // non-zero: rgba is the cut-out subject (mask in rgba alpha), depth is cropped to it
          statue: bool,                // with subject: two-sided free-standing build; maxDepth/20 = thickness scale
          mode?: 'mural' | 'ground' | 'map', stair?: bool,  // w10 build modes; map: rgba is the whole photo at 128*n x 128*m, depth null
          smooth?: bool,               // slabs and stairs on edges (shapes.js); undefined = off; ignored for mural/ground/map
          target?: string,             // w5b-infra: gamever.js target id; the palette is narrowed to it (core paletteFor) and shapes use it
          levels?: bool } }            // w5b-infra: brighten a very dark photo first (core autoLevels); app.js on, live off
```
Response (worker -> main): `{ id, model, mesh, ms: { model, mesh }, map, pal }` or `{ id, error }`. `map` (map mode only): the bytes the in-game map will hold, `color*4 + shade`, index `x + z*w`.
`model.grid`, `model.shape` and the `mesh` arrays are transferred. `mesh` is the output of `meshModel` (below).

Scheduling: `app.js` keeps at most one job in flight. Slider moves while a job runs only mark it dirty; when the reply lands the newest settings are sent. Replies for an older photo are dropped (`validFrom`).

Worker steps: (w5b-infra) `autoLevels` when `opts.levels`: one gain for all channels when the median luminance inside the mask is under 25% and the 99th percentile under 45% (other photos are left byte for byte) -> mask (alpha >= 80 for a subject, else 128; specks dropped, pin holes filled) -> depth normalized inside the mask + 3x3 median + joint bilateral -> matchBlocks (exact, 32^3 Oklab candidate grid per palette) -> `voxelizeStatue` (subject + statue) or `voxelize` (relief) -> `removeIslands` (face+edge connected; keeps the biggest part and parts >= 12 blocks and 5% of it) -> `shapeModel` when `smooth`.
In statue mode `sz` is back + front thickness: z < center plane is the back half (darker matched colors), front faces still +Z.

## Mesh (`mesh.js`)

- `shadeTable(BLOCKS)` -> Float32Array of linear RGB per (block, face), Minecraft-style shade baked in, up faces use `block.top` when present (top 1.0, front/back 0.86, east/west 0.72, bottom 0.5).
- `meshModel(m, table)` -> `{ pos, col, uv, idx, layerEnd }`. Only faces next to air. Faces are written layer by layer, so `layerEnd[y]` (index count) is where layer y ends.
- Shaped cells (`model.shape`) are meshed as half-size sub-cells (`OCC` in shapes.js), with exact culling against their neighbors.
- `capFaces(m, top, table)` -> the top faces of layer `top` that a block above would hide; shown when the view is cut at `top`.

## shapes.js

- `shapeModel(m, { palette, version, tol })` -> m, in place: sets `m.shape`, may recolor edge cells to a block with half blocks within `tol` (Oklab, hue counted double; default `TOL` 0.05) from the same palette, rebuilds `counts`. Rules: top/bottom surface cells with a one-block step get stairs (tall side toward the solid side), one-wide ridges get slabs; the ground below the model counts as solid; cells next to a hollow inside are never shaped.
- `materials(m)` -> Map item id -> `{ n, rgb }`; `itemId(b, s)`, `stateLabel(b, s)` for lists and guides.
- `HALF[blockIndex]` -> `{ slab, stairs, bslab, bstairs, since, javaOnly }` or null. Terracotta has none. Concrete and wool have Java 26.3 slabs/stairs (`javaOnly`, `bslab` null): used only for Java 26 targets; `bedrockState` exports them as the full block.
- Exporters: `javaState(b, s)` / `bedrockState(b, s, quarter)` in export-common.js; `usedBlocks(m).states` lists [block, shape] pairs and `at(b, s)` their palette slot.

## view3d.js

`const view = createView(el)`
- `view.setModel(m, mesh?)` – show a model; meshes on the main thread if `mesh` is not given.
- `view.setLayer(n)` – show layers 1..n (draw range + cap; no re-mesh).
- `view.frame()` – put the camera in front of the build. `view.resetFraming()` – re-frame on the next model (new photo).
- `view.capture({ width, height, fps, seconds, path, background?, onFrame })` – captures run one at a time (a second call waits for the first; they share one hidden canvas). Renders a camera path at a fixed size, frame by frame, on its own hidden canvas (the live view just freezes), then restores the user's layer. `path(k, i, n) -> { angle, layer, zoom? }` gives the camera angle in radians from straight-on front, the share of layers shown (0..1, 0 = none) and an optional zoom (>1 = closer) per frame, `k = i/(n-1)`. `background` (CSS color) replaces the sky for this capture only; a theme change during a capture is applied when it ends. `onFrame(canvas, i, n)` is awaited after each render (draw it, make a `VideoFrame`, etc.; read the canvas before your first `await`).
- `view.hold(async fn)` – freezes the build while `fn` runs (several captures in a row): `setModel`/`setLayer` calls meanwhile are kept and applied when the last hold ends. `capture` holds on its own.
- `view.stream(fps)` – `canvas.captureStream(fps)` of the live view.
- `view.onFrame(fn)` – called after every live render with the canvas; returns an unsubscribe function.
- `view.renderer` – the `THREE.WebGLRenderer` (`view.renderer.domElement` is the canvas).

## depth.js

The model runs in `depth.worker.js` (w5b-infra: creating it blocked the page for ~0.4 s on the main thread). `ensure()` resolves to the device name ('webgpu' | 'wasm'), not a pipeline: callers use the functions below.
- `ensure(progress?)` – load the model once (WebGPU fp16, else WASM q8). `progress(loadedBytes, totalBytes)`. Records `performance.measure('blockshot:depth-load', { detail: device })`.
- `preloadWhenIdle(progress?)` – start `ensure` when the visitor is idle (desktop, after the first build is drawn).
- `estimate(url | canvas)` -> `{ data, w, h }`. If inference fails on WebGPU, the worker rebuilds on WASM q8 and retries once.
- `estimateFast(canvas, width)` -> `{ data, w, h, mode }`: straight through the model at `width` rounded to a multiple of 14 (no resize to 518; ~15–20 ms on WebGPU at 252). `mode` 'direct', or 'estimate' after a failed direct call (then always estimate()).
- `retain()` -> `letGo()`: keeps the model loaded while a caller runs it directly (live mirror); `release()` (the 90 s idle free, or app.js on phones before the cutout model loads) ends the worker (frees all its memory); it does nothing until every holder lets go.

## live.js

`mountLive({ slot, view, useImage, rebuild, status, live })` adds the "Live mirror" button to `slot` and returns `{ start, stop, freeze, stats, tune, gpu, running }` (test handle `window.blockshotLive`). Mounted by the one marked block at the end of `app.js`; while `live.on` is true, `app.js` does not apply its own builds to the view, and Stop calls `rebuild()`. While on, it locks `#slot-export` buttons and `#shareGo` (lock.js reason `live`); a photo, paste, drop, sample or gallery pick stops live first.
- Per video frame (`requestVideoFrameCallback`, else rAF): mirrored frame -> depth at 252 wide (steps down to 182/126 if slow) -> EMA -> its own `pipeline.worker.js` instance at 64 blocks wide. A busy stage skips frames; nothing queues.
- Depth: `depth.js` `estimateFast(canvas, width)` (`stats.mode` = its `mode`).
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
- `song-ui.js`: `mountSong({ slot, view, stats, sheet, below })` renders controls into `slot`, downloads into `sheet`, lists into `below`, and draws into the page's shared `view` only between `activate()` and `deactivate()` (app.js `setTop`; app.js drops its own builds while `S.song`). Returns `{ useNotes, useFile, example, machine, arrangement, activate, deactivate }`. Imported when idle after first paint, or on the first switch; audio is transcribed with Spotify Basic Pitch (Apache-2.0 code + weights) loaded from jsDelivr only when an audio file is dropped. Test handle `window.blockshotSong`.
- Tests: `node test/redstone.mjs` (parser, quantize, layout, an independent redstone simulation `test/redstone-sim.mjs`, planted faults); real game: `test/game-redstone-java.sh`, `test/game-redstone-bedrock.sh` (place 5 ways, check every block/state, press the real button twice, compare the notes played per tick with the .mid).

## gamever.js (w5b-infra: "My Minecraft")

- `TARGETS` `{ 'java-26', 'java-1.21', 'java-1.20', bedrock }` -> `{ label, java, bedrock? }`; `java` is the OLDEST version in the bucket (1.21.x = 1.21, so pale oak and resin from 1.21.4 are 26-only). Bedrock gets every palette block (all named by BDS 1.26.70) but no Java-only half blocks. `DEFAULT_TARGET` 'java-1.20' (w17: the most compatible bucket; a 26.3 default gave 1.21 players a pack with holes); `savedTarget()` / `saveTarget(t)` (localStorage `blockshot:mc`).
- `blockOk(t, b)`, `halfOk(t, HALF[b])`, `target(t)` (also takes a plain Java version string, as the Node tests pass), `packFormat(javaVersion)`.
- core.js `paletteFor(preset, t)` registers `'<preset>@<t>'` in `PALETTES` (so every palette-keyed cache keys by target). Plain preset keys still mean Java 1.20.1.
- Exports read the model, never the picker: export-common `modelNeeds(m)` -> `{ java, javaOnly, pack }` from the cells (blocks and half blocks). Java datapacks (photo, museum, map art) declare `pack_format`/`min_format` = `pack` (15 / 48 / 61 / 121, max 129) through export-java `packMeta`; the steps say "Works on Java <java> and newer". Bedrock steps add `JAVA_ONLY_NOTE` when `javaOnly`. DataVersion stays 3465 (1.20.1) everywhere; the game upgrades it (proven on 1.20.1, 1.21.1 and 26.3 servers).
- The picker ("Which Minecraft do you play?", `#mcver`) is in the export sheet, above the Java/Bedrock buttons (ingame.js); live.js sends the same `target`. The Java button shows `modelNeeds(S.m).java` ("works on X and newer"); older Java picks with smooth edges on get a one-tap "Have Java 26.3 or newer? Use smoother edges" (picks java-26, rebuilds). app.js stamps each model with the pick it was built for (`S.m.target`); while a rebuild for a new pick is on its way the downloads wait (`syncExport`, derived from state, never a lock left set).
- `save.js` `saveFile(bytes|Blob, name, type?)`: every photo-side download (ingame, map art, museum, share; the song UI keeps its own until it moves out). The blob URL lives until the next save (iOS asks "Download?" and reads the URL only when that is tapped).

## gallery.js / guide.js / browser harness (w5c)

- `gallery.js`: `ITEMS` carry `what` (share title word), `mode` (Build-as for the example) and `mask` (a baked subject mask `gallery/<id>-mask.png`, grey = alpha, 16 levels; `decodeMask` gives `{ canvas, box }` like cutout.js `toMask`, box where alpha > 127). Masked examples show as statues. The strip's second card is the song (`onSong`). Re-bake masks with `node test/browser.mjs masks <url> <outdir>` (in-page cutout model; taps for trulli/basilica).
- First paint (w16): `gallery/<first id>-job.bin` is the first example's first build input, prebaked (RGBA and depth at the build size, exactly what app.js would send the worker). index.html preloads it; app.js sends it to the worker before `createView` (the worker is created first thing), so the build runs while WebGL starts. The photo, depth and mask load after the first frame; a slider or mode change made before then is built once they are in. Lists below the view (materials, layer guide) draw after the first frame. `node test/job.mjs` fails when the file no longer matches the item's photo, depth, mask, settings or mode: re-bake with `node test/browser.mjs job <url> gallery/<id>-job.bin` (it also checks the prebaked and normal builds give the same model). A change to how app.js downscales or cuts out a photo needs a re-bake too (the hash can't see code).
- `guide.js`: denser pages (cells 2.3 mm, 2.1 mm to keep a layer whole; legend beside the grid when it is too wide). Half-block cells mark the filled quarters (lower half: light with a dark slash; upper half: dark with a light slash) and the legend leads with a shape tag (▄ ▀ ▲N ▼N; full state name in `title`).
- `test/browser.mjs` (headless Chrome over CDP, no download completes): `timing` / `warm` (first paint via the `blockshot:*` performance marks), `shots` (proof screenshots at 375x812 and 1280x800; `PHOTO=<jpg>` builds an own photo through the real file input), `og` (og.png), `songthumb`, `model`, `masks`, `job` (the prebaked first build). `warm` leaves the priming page (about:blank) before the timed load.
- `test/meta.mjs`: the OG/Twitter image and url hosts match `SITE_URL` in config.js, og.png is 1200x630. Change both when the domain is set.
