import type { OKLab, Palette, RGB } from './types';

export function hexToRgb(hex: string): RGB {
  const clean = hex.trim().replace(/^#/, '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0').slice(0, 6);
  const num = Number.parseInt(full, 16);
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

export function rgbToHex({ r, g, b }: RGB): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
  );
}

function srgbChannelToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function linearToSrgbChannel(v: number): number {
  const clamped = Math.max(0, Math.min(1, v));
  const s =
    clamped <= 0.0031308
      ? 12.92 * clamped
      : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.round(s * 255);
}

/** Björn Ottosson's OKLab perceptual color space */
export function rgbToOklab(rgb: RGB): OKLab {
  const r = srgbChannelToLinear(rgb.r);
  const g = srgbChannelToLinear(rgb.g);
  const b = srgbChannelToLinear(rgb.b);

  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);

  return {
    L: 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    a: 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    b: 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  };
}

export function oklabToRgb(lab: OKLab): RGB {
  const l_ = lab.L + 0.3963377774 * lab.a + 0.2158037573 * lab.b;
  const m_ = lab.L - 0.1055613458 * lab.a - 0.0638541728 * lab.b;
  const s_ = lab.L - 0.0894841775 * lab.a - 1.291485548 * lab.b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const r = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const b = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

  return {
    r: linearToSrgbChannel(r),
    g: linearToSrgbChannel(g),
    b: linearToSrgbChannel(b),
  };
}

export function relativeLuminance(rgb: RGB): number {
  return (
    0.2126 * srgbChannelToLinear(rgb.r) +
    0.7152 * srgbChannelToLinear(rgb.g) +
    0.0722 * srgbChannelToLinear(rgb.b)
  );
}

export interface CompiledPalette {
  rgb: RGB[];
  lab: OKLab[];
}

export function compilePalette(palette: RGB[]): CompiledPalette {
  return {
    rgb: palette,
    lab: palette.map(rgbToOklab),
  };
}

export function findNearestColorIndex(
  r: number,
  g: number,
  b: number,
  compiled: CompiledPalette,
  useOklab: boolean,
): number {
  const cr = Math.max(0, Math.min(255, r));
  const cg = Math.max(0, Math.min(255, g));
  const cb = Math.max(0, Math.min(255, b));

  let bestIdx = 0;
  let bestDist = Number.POSITIVE_INFINITY;

  if (useOklab) {
    const target = rgbToOklab({ r: cr, g: cg, b: cb });
    for (let i = 0; i < compiled.lab.length; i++) {
      const p = compiled.lab[i]!;
      const dL = target.L - p.L;
      const da = target.a - p.a;
      const db = target.b - p.b;
      const dist = dL * dL + da * da + db * db;
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
  } else {
    for (let i = 0; i < compiled.rgb.length; i++) {
      const p = compiled.rgb[i]!;
      const dr = cr - p.r;
      const dg = cg - p.g;
      const db = cb - p.b;
      const dist = dr * dr + dg * dg + db * db;
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
  }

  return bestIdx;
}

/** Palette size limits, shared by the studio, the GPU shaders, color extraction and PSD export */
export const MIN_INKS = 2;
export const MAX_INKS = 16;

export const BUILTIN_PALETTES: Palette[] = [
  {
    id: 'mac-1bit',
    name: 'Classic Mac 1-Bit',
    colors: ['#0f0f10', '#f4f2eb'],
    description: 'High-contrast paper & ink binary palette',
  },
  {
    id: 'mars-blue',
    name: 'Mars Ocean Mono',
    colors: ['#0c2766', '#eef4ff'],
    description: 'Deep cobalt & crisp near-white',
  },
  {
    id: 'riso-pink-teal',
    name: 'Riso Pink / Teal',
    colors: ['#161822', '#00838a', '#ff48b0', '#f7f3e8'],
    description: '4-color fluorescent risograph zine palette',
  },
  {
    id: 'newspaper-cmyk',
    name: 'Newsprint CMYK',
    colors: ['#141414', '#009fe3', '#e6007e', '#ffed00', '#f5f0e1'],
    description: 'Editorial offset print primaries on warm stock',
  },
  {
    id: 'butterfly-afterglow',
    name: 'Stillwater Afterglow',
    colors: ['#14111c', '#5b4b8a', '#e87a6b', '#f5d7c6'],
    description: 'Lilac rotunda & coral afterglow tones',
  },
  {
    id: 'gameboy-dmg',
    name: 'Handheld 4-Tone',
    colors: ['#0f380f', '#306230', '#8bac0f', '#9bbc0f'],
    description: '4-step green LCD ramp',
  },
  {
    id: 'acid-thermal',
    name: 'Acid Thermal',
    colors: ['#09090b', '#3b1c8c', '#ff2a6d', '#d1f7ff', '#e7ff3b'],
    description: 'High-voltage poster ink set',
  },
  {
    id: 'neon-bloom',
    name: 'Neon Bloom',
    colors: ['#04002b', '#5b2fd6', '#ff3518', '#ffe83d'],
    description: 'Violet, red and yellow light on near-black, made to glow',
  },
  {
    id: 'dusk',
    name: 'Dusk',
    colors: ['#0c0619', '#4d2096', '#d2559a', '#ffd873'],
    description: 'Violet and rose rising to candle gold, made to glow',
  },
  {
    id: 'ember',
    name: 'Ember',
    colors: ['#0a0509', '#6b1236', '#f2592a', '#ffd890'],
    description: 'Wine and orange rising to warm cream, made to glow',
  },
  {
    id: 'hearth',
    name: 'Hearth',
    colors: ['#060a18', '#1d3a6e', '#e0703a', '#ffe7b0'],
    description: 'Cold blue air that turns warm where the light is, made to glow',
  },
  {
    id: 'ice',
    name: 'Ice',
    colors: ['#050b18', '#17406f', '#5fa8d8', '#f2fbff'],
    description: 'Deep blue rising to frost white, made to glow',
  },
  {
    id: 'aurora',
    name: 'Aurora',
    colors: ['#04100f', '#0d4a4a', '#2fc48d', '#e8ffb0'],
    description: 'Deep teal rising to pale green light, made to glow',
  },
  {
    id: 'lamplight',
    name: 'Lamplight',
    colors: ['#0a0806', '#4a2c12', '#d98324', '#ffe9a8'],
    description: 'Brown and amber under a street lamp, made to glow',
  },
  {
    id: 'moonstone',
    name: 'Moonstone',
    colors: ['#08080f', '#3b3560', '#9a8fc9', '#fff3e0'],
    description: 'Muted violet with a warm white light, made to glow',
  },
  {
    id: 'cornflower',
    name: 'Cornflower',
    colors: ['#050b18', '#012146', '#0e60ff', '#ffffff'],
    description: 'One electric blue on deep navy with a pure white light, made to glow',
  },
  {
    id: 'orchid',
    name: 'Orchid',
    colors: ['#0a0618', '#3a1f7a', '#e45fa8', '#ffe3d0'],
    description: 'Hot pink on deep violet with a blush light, made to glow',
  },
  {
    id: 'rain',
    name: 'Rain',
    colors: ['#07041a', '#4a2fd0', '#d4237f', '#ff3b1c', '#ffc93a'],
    description: 'Neon signs on wet asphalt, for pictures that keep their own colors',
  },
];
