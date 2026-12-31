# AGENTS.md — Halftone / Dither Studio

Guidance for all coding agents working in `dither-studio` (including parallel worktrees).

## 1. Architecture & Strict Boundaries

Keep image-processing math cleanly decoupled from React and browser DOM APIs so every algorithm can be tested deterministically in Node via Vitest:

- `src/core/types.ts` — Shared contracts (`PixelBuffer`, `DitherOptions`, `DitherResult`, `AlgorithmId`, `RisoConfig`).
- `src/core/color.ts` — sRGB ↔ Linear ↔ OKLab math, palette compilation, nearest-color lookup, built-in palettes.
- `src/core/preprocess.ts` — Pure buffer scaling, brightness/contrast/gamma, grayscale.
- `src/core/algorithms/` — One self-contained module per algorithm family (`bayer.ts`, `blueNoise.ts`, `errorDiffusion.ts`, `halftone.ts`, plus future modules like `riemersma.ts`, `stipple.ts`).
  - **Rule:** Never import `react`, `window`, or `document` inside `src/core/algorithms/`, `src/core/color.ts`, `src/core/preprocess.ts`, or `src/core/risograph.ts`.
  - **Rule:** Use deterministic PRNG seeds (e.g., Mulberry32) for any stochastic algorithm so unit tests and visual benchmarks are reproducible.
- `src/core/exporters.ts` — Pure SVG string generation (`exportDitherToSvg`) plus thin browser download helpers. Keep pure serialization functions separate from `document`/`Blob` helpers so they stay testable in Node.
- `src/core/gpu/` (future) — WebGL 2 / WebGPU shader pipeline. Must include CPU fallback and parity checks against `src/core/algorithms/`.
- `src/ui/` — React panels and hooks shared by both apps. Keep UI state thin; delegate all pixel math to `src/core/`.
- `src/App.tsx` — **Dither Studio**, for pictures and words: posters, print, and text in motion.
- `src/glow/` — **Things That Glow**, for video. Served at `/glow/`.
  - **Rule:** Before adding a feature, decide which app it belongs to. Pictures and words go in Dither Studio, video goes in Things That Glow. Only add to both when both need it.

## 2. Parallel Worktree Discipline (Avoid Merge Conflicts)

Multiple agents may implement features concurrently in isolated git worktrees branched from `main`:

1. **Put new algorithms/features in new files first** (e.g., `src/core/algorithms/riemersma.ts`, `src/core/quantize.ts`, `src/core/gpu/pipeline.ts`).
2. **Keep shared-file edits minimal and additive** in `src/core/types.ts`, `src/core/algorithms/index.ts`, and `src/App.tsx`. Do not reformat or reorder unrelated lines in shared files.
3. **Add dedicated test files** (e.g., `tests/riemersma.test.ts`, `tests/quantize.test.ts`) rather than crowding `tests/core.test.ts`.
4. **Do not add npm dependencies** unless explicitly requested in the task brief. Pure TypeScript + standard Web APIs (Canvas 2D, WebGL 2, WebGPU, Web Workers) are preferred.

## 3. Coding & Quality Standards

- TypeScript runs with `strict: true`, `noUncheckedIndexedAccess: true`, `noUnusedLocals: true`, `noUnusedParameters: true`. Never weaken `tsconfig.json` or use `any` to silence errors.
- Pixel loops are hot paths: prefer typed arrays (`Uint8ClampedArray`, `Float32Array`, `Uint8Array`), precompute lookup tables/matrices outside inner loops, and avoid per-pixel heap allocations where practical.
- Perceptual color operations should default to **OKLab** (reusing `src/core/color.ts`) rather than Euclidean sRGB.
- UI aesthetic: dark printmaker/editorial studio (1px crisp hairlines, monospace readouts, pixel-crisp `image-rendering: pixelated`). Do not introduce generic rounded SaaS styling or third-party UI kits.

## 4. Required Verification Before Finishing

Every branch/PR must pass all three commands cleanly from the repo root:

```sh
npm run typecheck
npm test
npm run build
```

When reporting completion, summarize:
1. Files added/modified (and any shared-file touchpoints).
2. Key algorithmic/visual trade-offs or performance timings.
3. Exact verification output (`typecheck`, `test`, `build`).
