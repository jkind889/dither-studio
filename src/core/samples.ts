import type { PixelBuffer } from './types';

export type SampleId = 'sphere-wedge' | 'rotunda-glow' | 'editorial-grid';

export interface SampleMeta {
  id: SampleId;
  name: string;
  subtitle: string;
}

export const SAMPLES: SampleMeta[] = [
  {
    id: 'sphere-wedge',
    name: 'Lit Sphere + Gradient',
    subtitle: 'Ideal for testing banding, error worms, and OKLab falloff',
  },
  {
    id: 'rotunda-glow',
    name: 'Flooded Rotunda',
    subtitle: 'Warm afterglow sky & reflections — great for Risograph & blue noise',
  },
  {
    id: 'editorial-grid',
    name: 'Poster Geometry',
    subtitle: 'Sharp diagonals + tonal blocks — stresses Bayer & halftones',
  },
];

function clamp(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

export function generateSample(
  id: SampleId,
  width = 640,
  height = 480,
): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);

  if (id === 'sphere-wedge') {
    const cx = width * 0.48;
    const cy = height * 0.44;
    const radius = Math.min(width, height) * 0.31;

    for (let y = 0; y < height; y++) {
      const ny = y / height;
      for (let x = 0; x < width; x++) {
        const nx = x / width;
        const p = (y * width + x) * 4;

        // Bottom tonal calibration ramp
        if (ny > 0.84) {
          const ramp = nx * 255;
          data[p] = clamp(ramp);
          data[p + 1] = clamp(ramp * 0.98);
          data[p + 2] = clamp(ramp * 0.94);
          data[p + 3] = 255;
          continue;
        }

        // Subtle atmospheric backdrop
        let r = 20 + nx * 55 + (1 - ny) * 35;
        let g = 24 + (1 - ny) * 50 + nx * 25;
        let b = 45 + (1 - ny) * 95;

        const dx = (x - cx) / radius;
        const dy = (y - cy) / radius;
        const d2 = dx * dx + dy * dy;

        if (d2 <= 1) {
          const dz = Math.sqrt(1 - d2);
          // Key light (warm) + rim light (cyan)
          const key = Math.max(0, dx * -0.45 + dy * -0.55 + dz * 0.7);
          const spec = Math.pow(Math.max(0, dx * -0.3 + dy * -0.4 + dz * 0.86), 24);
          const rim = Math.pow(1 - dz, 2.5) * Math.max(0, dx * 0.8 + 0.2);

          r = 18 + key * 225 + spec * 180 + rim * 40;
          g = 22 + key * 165 + spec * 170 + rim * 180;
          b = 36 + key * 145 + spec * 180 + rim * 230;
        }

        data[p] = clamp(r);
        data[p + 1] = clamp(g);
        data[p + 2] = clamp(b);
        data[p + 3] = 255;
      }
    }
  } else if (id === 'rotunda-glow') {
    for (let y = 0; y < height; y++) {
      const ny = y / height;
      for (let x = 0; x < width; x++) {
        const nx = x / width;
        const p = (y * width + x) * 4;
        const horizon = 0.56;
        const inWater = ny > horizon;
        const sy = inWater ? horizon - (ny - horizon) * 0.9 : ny;

        // Twilight lilac-to-coral sky gradient
        const sunDx = nx - 0.5;
        const sunDy = (sy - 0.34) * 1.3;
        const sunDist = Math.sqrt(sunDx * sunDx + sunDy * sunDy);
        const glow = Math.exp(-sunDist * 3.1);

        let r = 34 + (1 - sy) * 32 + glow * 220;
        let g = 28 + sy * 48 + glow * 130;
        let b = 68 + (1 - sy) * 105 + glow * 105;

        // Silhouette ring canopy + pillars
        const archX = Math.abs(nx - 0.5);
        const inPillar =
          sy > 0.25 &&
          sy < horizon &&
          (Math.abs(archX - 0.28) < 0.025 ||
            Math.abs(archX - 0.14) < 0.02 ||
            Math.abs(archX - 0.39) < 0.022);
        const inCanopy =
          archX < 0.42 && Math.abs(sy - (0.24 + archX * archX * 0.35)) < 0.032;

        if (inPillar || inCanopy) {
          r *= 0.22;
          g *= 0.24;
          b *= 0.34;
        }

        // Rippled water darkening
        if (inWater) {
          const ripple = Math.sin(y * 0.65 + Math.sin(x * 0.06) * 2.4) * 14;
          r = r * 0.72 + ripple;
          g = g * 0.74 + ripple;
          b = b * 0.85 + ripple;
        }

        data[p] = clamp(r);
        data[p + 1] = clamp(g);
        data[p + 2] = clamp(b);
        data[p + 3] = 255;
      }
    }
  } else {
    // Editorial Swiss poster geometry
    for (let y = 0; y < height; y++) {
      const ny = y / height;
      for (let x = 0; x < width; x++) {
        const nx = x / width;
        const p = (y * width + x) * 4;

        let r = 238 - ny * 26;
        let g = 232 - ny * 28;
        let b = 216 - ny * 20;

        // Diagonal crimson/pink slash
        const diag = nx * 0.85 + ny * 0.65;
        if (diag > 0.62 && diag < 0.88) {
          const shade = (diag - 0.62) / 0.26;
          r = 245 - shade * 55;
          g = 58 + shade * 60;
          b = 148 + shade * 40;
        }

        // Teal orbital circle
        const cx = nx - 0.66;
        const cy = (ny - 0.46) * (height / width);
        const d = Math.sqrt(cx * cx + cy * cy);
        if (d < 0.24) {
          const grad = 1 - d / 0.24;
          r = 12 + grad * 32;
          g = 115 + grad * 90;
          b = 135 + grad * 85;
        }

        // Deep cobalt brutalist block
        if (nx > 0.1 && nx < 0.42 && ny > 0.56 && ny < 0.88) {
          const t = (nx - 0.1) / 0.32;
          r = 18 + t * 28;
          g = 36 + t * 52;
          b = 98 + t * 95;
        }

        data[p] = clamp(r);
        data[p + 1] = clamp(g);
        data[p + 2] = clamp(b);
        data[p + 3] = 255;
      }
    }
  }

  return { width, height, data };
}
