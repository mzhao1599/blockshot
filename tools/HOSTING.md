# Hosting Blockshot

Blockshot is a static site. `node tools/release.mjs` builds `dist/`. Upload `dist/` as is.

## What a release looks like

- `dist/index.html` is the only file that changes between releases.
- `dist/r/<VERSION>/` holds every module and asset of one release, including both workers and `gallery/`.
  - Every relative import resolves inside that folder. That includes the worker's nested imports, such as `pipeline.worker.js -> modes.js -> mapart.js -> export-java.js -> export-common.js`.
  - So a page opened on an older release keeps loading that release's files after a newer one goes out.
- `release.mjs` adds to `dist/` and never deletes anything. Older `r/<V>/` folders stay as long as you build on top of the previously deployed `dist/`.
  - **GitHub Pages:** keep `dist/` as a worktree of the `gh-pages` branch.
  - **Netlify / Cloudflare Pages:** keep `dist/` as a persistent folder that you deploy in full each time.
- `release.mjs` refuses to rewrite a `VERSION` that is already in `dist/r/` with different bytes. Bump `VERSION` in `index.html` first.
- It also checks the committed ledger `tools/releases.json` (a sha256 per file for every released `VERSION`), so a fresh clone with no `dist/` can't re-release a `VERSION` with other bytes. A release adds its entry: commit `tools/releases.json` with it. It warns when a release the ledger lists is missing from `dist/r/`.
- Only tracked files ship (`git ls-files`); untracked ones are named in a warning and left out.
- To prune, delete an `r/<V>/` folder only after no open tab can still be on it. A week is plenty.
- Dev still runs from the flat repo: `python3 tools/serve.py 8774` (the `?v=` import map in index.html).
- To try a release locally: `python3 tools/serve.py 8876 dist --prod [--coi] [--log]`. This sends the headers below.

## Headers

| Path | Header | Why |
|---|---|---|
| `/` and `/index.html` | `Cache-Control: no-cache` | The page must revalidate on every visit to pick up a new release. |
| `/r/*` | `Cache-Control: public, max-age=31536000, immutable` | A release folder never changes. |
| `/*` (optional, recommended) | `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: credentialless` | Threaded WASM for devices without WebGPU (measured below). |

`release.mjs` writes these rules to `dist/_headers` (the Netlify and Cloudflare Pages format). It also writes `.nojekyll` for GitHub Pages.

## Cross-origin isolation: measured, not guessed (2026-12-13, Chromium in the Claude browser pane, 10-core Mac)

Depth Anything V2 small on the bulldog gallery photo. Each figure is the median of 7 runs after one warm-up, for two separate page loads.

| Where depth runs | Backend | Isolated (COOP/COEP) | Median per photo | Live frame (252 x 182) |
|---|---|---|---|---|
| `depth.worker.js` (the app since w5b) | WASM q8 | no | 3341 ms, 3629 ms | 434 ms, 367 ms |
| `depth.worker.js` (the app since w5b) | WASM q8 | yes | 2163 ms, 1919 ms | 313 ms, 254 ms |
| main thread (before w5b, for reference) | WASM q8 | no (1 ORT thread) | 4626 ms, 4310 ms | |
| main thread (before w5b, for reference) | WASM q8 | yes (4 ORT threads) | 1873 ms, 1900 ms | |
| `depth.worker.js` | WebGPU fp16 (the default when the browser has WebGPU) | either | 158 to 195 ms | 15 to 24 ms |

What this means:
- In the app's worker, isolation makes the WASM fallback about 1.7x faster: about 2 s instead of about 3.5 s per photo. WebGPU does not need it.
- The first non-isolated worker run overlapped a Java test server, so its numbers are noisier.
- Who gets the WASM fallback: browsers without WebGPU in a worker, for example Firefox on macOS and Linux, older Safari, and some Android phones.
- Under `COEP: credentialless`, the page still loaded everything: the fonts (Google Fonts), three.js and transformers.js (jsDelivr), the model (Hugging Face), the first build, and the depth worker on WebGPU.
- Not checked: Safari.
  - Safari does not support `credentialless`, so it simply stays non-isolated. That costs speed only and breaks nothing.
  - `require-corp` would isolate Safari too, but every cross-origin file then needs CORS or CORP. The Google Fonts `<link>` would need `crossorigin="anonymous"`.
- **Site-wide COEP also blocks cross-origin iframes** that don't opt in, for example an embedded video. Drop the `/*` block from `_headers` if the page ever needs one.

**GitHub Pages cannot set headers.** Isolation there would need [coi-serviceworker](https://github.com/gzuidhof/coi-serviceworker) (MIT). It is a ~2 KB `coi-serviceworker.js` served from the site root and loaded by a `<script>` in index.html; it reloads the page once to add the headers. It was not downloaded (downloads are not approved in this lane). Without it, GitHub Pages works but is non-isolated: WebGPU users notice nothing, and WASM users wait about 3.5 s per photo instead of about 2 s. Cloudflare Pages or Netlify with `_headers` avoids the extra file and the reload.

## Self-hosting the libraries (not done: it would need downloads)

The page loads these from CDNs today. To self-host, fetch them once and put them under the release, then point the import map in index.html and `LIB` in `depth.worker.js` / `cutout.js` at them:
- three.js 0.170.0: `build/three.module.js` and `examples/jsm/controls/OrbitControls.js` (view3d.js imports only that addon) from `https://cdn.jsdelivr.net/npm/three@0.170.0/`.
- transformers.js 4.3.2: `https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/` (`transformers.web.min.js` and the onnxruntime-web `.wasm`/`.mjs` files it loads; set `env.backends.onnx.wasm.wasmPaths` to the local folder).
- mp4-muxer 5.2.2 (MIT, share.js `MUXER`): `https://cdn.jsdelivr.net/npm/mp4-muxer@5.2.2/build/mp4-muxer.mjs`.
- @spotify/basic-pitch 1.0.1 (Apache-2.0, song-ui.js `BP`, only loaded when an audio file is dropped) and its model files.
- The models stay on Hugging Face unless you also mirror `onnx-community/depth-anything-v2-small` (Apache-2.0) and the SlimSAM model (Apache-2.0) and set `env.remoteHost`.
- Fonts: Pixelify Sans and Inter (both OFL) as woff2 files with an `@font-face` block, replacing the Google Fonts `<link>`.

Self-hosting also removes every cross-origin request, so `COEP: require-corp` would then work in Safari too.

## Proof (2026-12-13)

These steps were run against `serve.py --prod --log`. The log is at `proof/w5b/release-access.log`.
1. Released `2026-12-13.4` and opened tab A.
2. Released `2026-12-13.5-proof` on top of the same `dist/`. That release renamed an export in `export-common.js`, so mixing the two releases would break.
3. `r/2026-12-13.4/` checksums were unchanged.
4. Tab A kept working on its own release:
   - Java export worked.
   - Live mirror started new workers from `r/2026-12-13.4/`: 49 builds, no errors.
5. A new tab B loaded only from `r/2026-12-13.5-proof/` and its export worked.
6. The workers' nested modules (`export-common.js`, `palette.js`, `gamever.js`) were fetched by folder path, for example `GET /r/2026-12-13.4/export-common.js`.
