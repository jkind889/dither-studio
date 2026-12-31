import { useMemo, useState } from 'react';
import type { HalftoneSpotShape } from '../core/algorithms/halftoneShapes';
import { DEFAULT_BLOCKS, type BlockSettings } from '../core/blocks';
import { MIN_RADIUS } from '../core/enhance';
import { DEFAULT_GRADIENT_STOPS, type GradientStop } from '../core/gradientMap';
import type { LookSettings } from '../core/looks';
import { addPalette } from '../core/palettes';
import { addPattern } from '../core/patterns';
import type { AlgorithmId, DitherOptions, PreprocessOptions } from '../core/types';
import { usePaletteEditor, type InkListeners } from './usePaletteEditor';
import { usePatternBook } from './usePatternBook';

/** Everything between a picture and its dithered version, for stills and video alike */
export function useDitherSettings(inkListeners?: InkListeners) {
  const [preprocess, setPreprocess] = useState<PreprocessOptions>({
    pixelScale: 2,
    brightness: 0,
    contrast: 8,
    gamma: 1.0,
    grayscale: false,
  });
  const [sharpenAmount, setSharpenAmount] = useState(0);
  const [sharpenRadius, setSharpenRadius] = useState(MIN_RADIUS);
  const [sCurve, setSCurve] = useState(0);
  const [blocksEnabled, setBlocksEnabled] = useState(false);
  const [blocks, setBlocks] = useState<BlockSettings>(DEFAULT_BLOCKS);
  const [gradientStops, setGradientStops] = useState<GradientStop[]>(DEFAULT_GRADIENT_STOPS);
  const [gradientEnabled, setGradientEnabled] = useState(false);

  const [algorithm, setAlgorithm] = useState<AlgorithmId>('atkinson');
  const [serpentine, setSerpentine] = useState(true);
  const [useOklab, setUseOklab] = useState(true);
  const [mixInks, setMixInks] = useState(false);
  const [strength, setStrength] = useState(1.0);
  const [halftoneCellSize, setHalftoneCellSize] = useState(6);
  const [halftoneAngle, setHalftoneAngle] = useState(30);
  const [halftoneShape, setHalftoneShape] = useState<HalftoneSpotShape>('circle');
  /** Light spilling from the lightest ink, 0 (off) to 1 */
  const [glow, setGlow] = useState(0);

  const palette = usePaletteEditor(inkListeners);
  const patterns = usePatternBook();
  const pattern = patterns.grid;

  /** For any engine. The same object until one of these settings changes. */
  const options = useMemo<Omit<DitherOptions, 'algorithm'>>(
    () => ({
      palette: palette.rgb,
      serpentine,
      strength,
      halftoneCellSize,
      halftoneAngle,
      useOklab,
      pattern,
      mixInks,
    }),
    [palette.rgb, serpentine, strength, halftoneCellSize, halftoneAngle, useOklab, pattern, mixInks],
  );

  const look: LookSettings = {
    algorithm,
    strength,
    serpentine,
    useOklab,
    mixInks,
    pixelScale: preprocess.pixelScale,
    glow,
    inks: palette.hexes,
    gradient: gradientEnabled
      ? gradientStops.map(({ position, hex }) => ({ position, hex }))
      : null,
    pattern: algorithm === 'pattern' ? pattern : null,
    halftone:
      algorithm === 'halftone'
        ? { cellSize: halftoneCellSize, angle: halftoneAngle, shape: halftoneShape }
        : null,
  };

  const applyLook = (next: LookSettings, name: string) => {
    setAlgorithm(next.algorithm);
    setStrength(next.strength);
    setSerpentine(next.serpentine);
    setUseOklab(next.useOklab);
    setMixInks(next.mixInks);
    setPreprocess((p) => ({ ...p, pixelScale: next.pixelScale }));
    setGlow(next.glow);
    palette.switchTo((book) => addPalette(book, name, next.inks));
    setGradientEnabled(next.gradient !== null);
    if (next.gradient) {
      setGradientStops(next.gradient.map((s, i) => ({ ...s, id: `look-${i + 1}` })));
    }
    const { pattern: grid, halftone } = next;
    if (grid) patterns.change((book) => addPattern(book, name, grid));
    if (halftone) {
      setHalftoneCellSize(halftone.cellSize);
      setHalftoneAngle(halftone.angle);
      setHalftoneShape(halftone.shape);
    }
  };

  return {
    preprocess,
    setPreprocess,
    sharpenAmount,
    setSharpenAmount,
    sharpenRadius,
    setSharpenRadius,
    sCurve,
    setSCurve,
    blocksEnabled,
    setBlocksEnabled,
    blocks,
    setBlocks,
    gradientStops,
    setGradientStops,
    gradientEnabled,
    setGradientEnabled,
    algorithm,
    setAlgorithm,
    serpentine,
    setSerpentine,
    useOklab,
    setUseOklab,
    mixInks,
    setMixInks,
    strength,
    setStrength,
    halftoneCellSize,
    setHalftoneCellSize,
    halftoneAngle,
    setHalftoneAngle,
    halftoneShape,
    setHalftoneShape,
    glow,
    setGlow,
    palette,
    patterns,
    options,
    look,
    applyLook,
  };
}

export type DitherSettings = ReturnType<typeof useDitherSettings>;
