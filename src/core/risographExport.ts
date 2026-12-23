import { halftoneSpotThreshold } from './algorithms/halftone';
import { extractInkCoverage } from './risograph';
import type { PixelBuffer, RisoConfig, RisoInkLayer } from './types';

export interface RisoSvgExportOptions {
  /** Output scale multiplier per source pixel (default: 1) */
  scale?: number;
  /** Render registration crosshairs in the print margin (default: true) */
  includeRegistrationMarks?: boolean;
  /** Render corner crop marks in the print margin (default: true) */
  includeCropMarks?: boolean;
  /** Print margin size in SVG user units when marks are enabled (default: 24) */
  margin?: number;
}

export interface RisoPlateSvg {
  id: string;
  name: string;
  hex: string;
  svg: string;
}

export interface RisoSvgExportResult {
  combinedSvg: string;
  plates: RisoPlateSvg[];
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeSvgId(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9_-]/g, '-');
  return cleaned.length > 0 ? cleaned : 'plate';
}

function fmt(n: number): string {
  return Number(n.toFixed(3)).toString();
}

/**
 * Extracts a run-length merged SVG `<path>` string for a single Risograph ink
 * plate using the exact same ink coverage & rotated halftone screening math
 * as `runRisographSeparation`.
 */
function buildLayerPathData(
  source: PixelBuffer,
  layer: RisoInkLayer,
  originX: number,
  originY: number,
  scale: number,
): string {
  const { width, height, data } = source;
  const cellSize = Math.max(2, layer.cellSize);
  const angle = layer.angle;
  const offsetX = layer.offsetX;
  const offsetY = layer.offsetY;
  const gain = layer.gain;
  const channel = layer.channel;

  const segments: string[] = [];
  const rowMask = new Uint8Array(width);
  const scaleStr = fmt(scale);

  for (let y = 0; y < height; y++) {
    const sy = Math.max(0, Math.min(height - 1, Math.round(y - offsetY)));
    const srcRow = sy * width;

    for (let x = 0; x < width; x++) {
      const sx = Math.max(0, Math.min(width - 1, Math.round(x - offsetX)));
      const sp = (srcRow + sx) * 4;
      const coverage = Math.max(
        0,
        Math.min(
          1,
          extractInkCoverage(data[sp]!, data[sp + 1]!, data[sp + 2]!, channel) *
            gain,
        ),
      );
      const threshold = halftoneSpotThreshold(x, y, cellSize, angle);
      rowMask[x] = coverage > threshold ? 1 : 0;
    }

    const ry = fmt(originY + y * scale);
    let x = 0;
    while (x < width) {
      if (rowMask[x] === 0) {
        x++;
        continue;
      }
      let runEnd = x + 1;
      while (runEnd < width && rowMask[runEnd] === 1) {
        runEnd++;
      }
      const rx = fmt(originX + x * scale);
      const rw = fmt((runEnd - x) * scale);
      segments.push(`M${rx} ${ry}h${rw}v${scaleStr}h-${rw}Z`);
      x = runEnd;
    }
  }

  return segments.join('');
}

function buildPrintMarksSvg(
  originX: number,
  originY: number,
  artW: number,
  artH: number,
  margin: number,
  includeCropMarks: boolean,
  includeRegistrationMarks: boolean,
): string {
  if (!includeCropMarks && !includeRegistrationMarks) return '';

  const parts: string[] = ['  <g id="print-marks" fill="none" stroke="#111111" stroke-width="0.75">'];

  if (includeCropMarks) {
    const gap = Math.min(4, margin * 0.2);
    const len = Math.max(6, margin - gap - 3);
    const x0 = originX;
    const y0 = originY;
    const x1 = originX + artW;
    const y1 = originY + artH;

    parts.push('    <g class="crop-marks">');
    // Top-left
    parts.push(`      <line x1="${fmt(x0 - gap - len)}" y1="${fmt(y0)}" x2="${fmt(x0 - gap)}" y2="${fmt(y0)}"/>`);
    parts.push(`      <line x1="${fmt(x0)}" y1="${fmt(y0 - gap - len)}" x2="${fmt(x0)}" y2="${fmt(y0 - gap)}"/>`);
    // Top-right
    parts.push(`      <line x1="${fmt(x1 + gap)}" y1="${fmt(y0)}" x2="${fmt(x1 + gap + len)}" y2="${fmt(y0)}"/>`);
    parts.push(`      <line x1="${fmt(x1)}" y1="${fmt(y0 - gap - len)}" x2="${fmt(x1)}" y2="${fmt(y0 - gap)}"/>`);
    // Bottom-left
    parts.push(`      <line x1="${fmt(x0 - gap - len)}" y1="${fmt(y1)}" x2="${fmt(x0 - gap)}" y2="${fmt(y1)}"/>`);
    parts.push(`      <line x1="${fmt(x0)}" y1="${fmt(y1 + gap)}" x2="${fmt(x0)}" y2="${fmt(y1 + gap + len)}"/>`);
    // Bottom-right
    parts.push(`      <line x1="${fmt(x1 + gap)}" y1="${fmt(y1)}" x2="${fmt(x1 + gap + len)}" y2="${fmt(y1)}"/>`);
    parts.push(`      <line x1="${fmt(x1)}" y1="${fmt(y1 + gap)}" x2="${fmt(x1)}" y2="${fmt(y1 + gap + len)}"/>`);
    parts.push('    </g>');
  }

  if (includeRegistrationMarks) {
    const r = Math.min(5, margin * 0.24);
    const arm = r * 1.6;
    const midX = originX + artW / 2;
    const midY = originY + artH / 2;
    const centers: Array<[number, number]> = [
      [midX, margin / 2],
      [midX, originY + artH + margin / 2],
      [margin / 2, midY],
      [originX + artW + margin / 2, midY],
    ];

    parts.push('    <g class="registration-marks">');
    for (const [cx, cy] of centers) {
      parts.push(`      <circle cx="${fmt(cx)}" cy="${fmt(cy)}" r="${fmt(r)}"/>`);
      parts.push(`      <line x1="${fmt(cx - arm)}" y1="${fmt(cy)}" x2="${fmt(cx + arm)}" y2="${fmt(cy)}"/>`);
      parts.push(`      <line x1="${fmt(cx)}" y1="${fmt(cy - arm)}" x2="${fmt(cx)}" y2="${fmt(cy + arm)}"/>`);
    }
    parts.push('    </g>');
  }

  parts.push('  </g>');
  return parts.join('\n');
}

/**
 * Generates crisp per-ink Risograph halftone vector SVG plates plus a combined
 * multiply-blended proof SVG on the configured paper stock, with optional
 * printmaker crop marks and registration crosshairs.
 */
export function exportRisographPlatesToSvg(
  source: PixelBuffer,
  config: RisoConfig,
  options: RisoSvgExportOptions = {},
): RisoSvgExportResult {
  const scale =
    options.scale !== undefined && Number.isFinite(options.scale) && options.scale > 0
      ? options.scale
      : 1;
  const includeRegistrationMarks = options.includeRegistrationMarks ?? true;
  const includeCropMarks = options.includeCropMarks ?? true;
  const hasMarks = includeRegistrationMarks || includeCropMarks;
  const rawMargin =
    options.margin !== undefined && Number.isFinite(options.margin)
      ? options.margin
      : 24;
  const margin = hasMarks ? Math.max(12, rawMargin) : 0;

  const artW = source.width * scale;
  const artH = source.height * scale;
  const originX = margin;
  const originY = margin;
  const svgW = artW + margin * 2;
  const svgH = artH + margin * 2;

  const marksSvg = buildPrintMarksSvg(
    originX,
    originY,
    artW,
    artH,
    margin,
    includeCropMarks,
    includeRegistrationMarks,
  );

  const plates: RisoPlateSvg[] = [];
  const combinedLayerGroups: string[] = [];

  for (const layer of config.layers) {
    const pathData = buildLayerPathData(source, layer, originX, originY, scale);
    const safeId = sanitizeSvgId(layer.id);
    const escapedId = escapeXml(layer.id);
    const escapedName = escapeXml(layer.name);
    const escapedHex = escapeXml(layer.hex);
    const escapedChannel = escapeXml(layer.channel);

    const commonAttrs =
      `id="plate-${safeId}" data-plate-id="${escapedId}" data-plate-name="${escapedName}" ` +
      `data-ink-hex="${escapedHex}" data-angle="${fmt(layer.angle)}" ` +
      `data-cell-size="${fmt(layer.cellSize)}" data-channel="${escapedChannel}"`;

    const pathLine =
      pathData.length > 0 ? `    <path fill="${escapedHex}" d="${pathData}"/>` : '';

    const plateLines = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${fmt(svgW)} ${fmt(svgH)}" width="${fmt(svgW)}" height="${fmt(svgH)}">`,
      `  <title>${escapedName} (${escapedHex})</title>`,
      `  <rect width="${fmt(svgW)}" height="${fmt(svgH)}" fill="#ffffff"/>`,
      `  <g ${commonAttrs} shape-rendering="crispEdges">`,
      ...(pathLine ? [pathLine] : []),
      `  </g>`,
      ...(marksSvg ? [marksSvg] : []),
      `</svg>`,
    ];

    plates.push({
      id: layer.id,
      name: layer.name,
      hex: layer.hex,
      svg: plateLines.join('\n'),
    });

    const combinedLines = [
      `    <g ${commonAttrs} style="mix-blend-mode: multiply" opacity="0.88" shape-rendering="crispEdges">`,
      ...(pathData.length > 0
        ? [`      <path fill="${escapedHex}" d="${pathData}"/>`]
        : []),
      `    </g>`,
    ];
    combinedLayerGroups.push(combinedLines.join('\n'));
  }

  const escapedPaper = escapeXml(config.paperHex);
  const combinedLines = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${fmt(svgW)} ${fmt(svgH)}" width="${fmt(svgW)}" height="${fmt(svgH)}">`,
    `  <title>Risograph Proof (${config.layers.length} plates)</title>`,
    ...(hasMarks
      ? [`  <rect width="${fmt(svgW)}" height="${fmt(svgH)}" fill="#ffffff"/>`]
      : []),
    `  <g id="riso-proof" style="isolation: isolate">`,
    `    <rect x="${fmt(originX)}" y="${fmt(originY)}" width="${fmt(artW)}" height="${fmt(artH)}" fill="${escapedPaper}"/>`,
    ...combinedLayerGroups,
    `  </g>`,
    ...(marksSvg ? [marksSvg] : []),
    `</svg>`,
  ];

  return {
    combinedSvg: combinedLines.join('\n'),
    plates,
  };
}
