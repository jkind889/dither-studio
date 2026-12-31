# Halftone / Dither Studio

Interactive bitmap, dithering, and Risograph print studio built with TypeScript, React, and Vite.

## Two apps, one core

- **Dither Studio** (`/`, `src/App.tsx`): pictures and words for posters and print, including text in motion.
- **Things That Glow** (`/glow/`, `src/glow/`): video and webcam made of light, saved as MP4, GIF or WebM.

Both use the engines in `src/core/` and the panels in `src/ui/`. They share your saved palettes, patterns and looks, but each remembers its own selection.

## What's included in v0.1

- **9 dithering engines** (`src/core/algorithms/`):
  - Error diffusion: **Atkinson (Mac 1-bit)**, **Floyd-Steinberg**, **Stucki**, **Jarvis-Judice-Ninke** (with toggleable serpentine scanning)
  - Ordered: **Blue Noise (Void-and-Cluster)**, **Bayer 2×2 / 4×4 / 8×8**
  - Painted: a 4×4 or 8×8 **pattern you draw yourself** (`src/core/patterns.ts`), saved in the browser
  - **Mix inks** (`src/core/algorithms/knoll.ts`): Knoll dithering for the Bayer and painted patterns, which blends hues more truly
  - Print screening: **Rotated Clustered-Dot Halftone**
- **Perceptual OKLab palette matching** (`src/core/color.ts`) + editable 2–16 ink palettes, saved in the browser
- **Risograph spot-color plate separator** (`src/core/risograph.ts`) with independent ink angles, cell sizes, misprint offsets, and subtractive multiply blending
- **Studio modes**: Single (with Before/After wipe), Side-by-Side Algorithm Compare, and Risograph, each with the untouched **Original** alongside on request
- **Pages** (`src/core/page.ts`): fill 11 × 17 in at 300 ppi or 1200 × 1610 px, either way up, from full-size photos. PNG, SVG and PSD exports open at their real size. A border in white or an ink is included in all of them. Looks keep the same coarseness on every page
- **Gradient maps** (`src/core/gradientMap.ts`): 2–8 editable shadow-to-highlight color stops, blended in OKLab, applied before dithering or used as a layer; can be built from the ink palette
- **Layers** (`src/core/layers.ts`): color, photo, and gradient layers around the dither, with order, visibility, opacity, and 8 blend modes (still images; included in PNG exports)
- **Stencils** (`src/core/stencil.ts`): print the picture only inside words you type or a lattice of holes, with any ink as the paper around them; included in every export. Words can use installed fonts or a font file, run horizontally or vertically, and have their own spacing, indents, margins and position (`src/core/lettering.ts`)
- **Color blocks** (`src/core/blocks.ts`): break the picture into flat blocks of mixed sizes before dithering
- **Loops** (`src/core/loop.ts`): a still in seamless motion (brightness, gradient, or sliding pattern), exported as GIF
- **Looks** (`src/core/looks.ts`): one tile sets engine, pattern, palette, gradient, strength, glow and pixel scale together; save your own in the browser
- **Sharpen size** (`src/core/enhance.ts`): edge sharpening that reaches 1–12 pixels, from texture to folds and shapes
- **Motion light** (Things That Glow, `src/core/media/motionLight.ts`): lights up what moves in a video over a dimmed scene, for rain, sparks or people
- **Glow** (`src/core/glow.ts`): light spilling from the lightest ink, included in PNG, GIF and WebM exports
- **Reels** (Things That Glow, `src/core/media/videoShape.ts`, `mp4.ts`): crop a video to 9:16 or 16:9 and save it all as a full HD MP4 without sound, stepped so no frame is dropped. Needs a browser with WebCodecs, such as Chrome
- **Video GIFs** (Things That Glow, `src/core/media/gifCapture.ts`): one full loop of a video as a GIF, stepped frame by frame so none are dropped
- **Transparent ink** (`src/core/transparency.ts`): drop one palette color from the preview and PNG exports
- **Exports** (`src/core/exporters.ts`): pixel-exact PNG and run-length merged vector SVG
- **Inputs**: 3 built-in procedural test scenes + file upload, drag-and-drop, and `Ctrl+V` clipboard paste

## Run

```sh
npm install
npm run dev       # http://localhost:5185 and http://localhost:5185/glow/
npm test          # Vitest core unit suite
npm run build     # Typecheck + production bundle
```
