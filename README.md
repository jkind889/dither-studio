# Halftone / Dither Studio

Interactive bitmap, dithering, and Risograph print studio built with TypeScript, React, and Vite.

## What's included in v0.1

- **9 dithering engines** (`src/core/algorithms/`):
  - Error diffusion: **Atkinson (Mac 1-bit)**, **Floyd-Steinberg**, **Stucki**, **Jarvis-Judice-Ninke** (with toggleable serpentine scanning)
  - Ordered: **Blue Noise (Void-and-Cluster)**, **Bayer 2×2 / 4×4 / 8×8**
  - Print screening: **Rotated Clustered-Dot Halftone**
- **Perceptual OKLab palette matching** (`src/core/color.ts`) + editable 2–8 ink palettes
- **Risograph spot-color plate separator** (`src/core/risograph.ts`) with independent ink angles, cell sizes, misprint offsets, and subtractive multiply blending
- **Studio modes**: Single (with Before/After wipe), Side-by-Side Algorithm Compare, and Risograph
- **Exports** (`src/core/exporters.ts`): pixel-exact PNG and run-length merged vector SVG
- **Inputs**: 3 built-in procedural test scenes + file upload, drag-and-drop, and `Ctrl+V` clipboard paste

## Run

```sh
npm install
npm run dev       # http://localhost:5185
npm test          # Vitest core unit suite
npm run build     # Typecheck + production bundle
```
