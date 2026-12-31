/** One encoded H.264 picture, in the order the encoder made them */
export interface Mp4Sample {
  data: Uint8Array;
  isKey: boolean;
  /** Place in the order of showing, counted from 0 */
  index: number;
}

export interface Mp4Movie {
  width: number;
  height: number;
  fps: number;
  /** The encoder's `avcC` description */
  description: Uint8Array;
  samples: Mp4Sample[];
}

/** Units of time per frame. Any number works, as long as whole frames stay whole. */
const FRAME_TICKS = 512;

const u8 = (...values: number[]) => Uint8Array.from(values);
function u16(...values: number[]): Uint8Array {
  return u8(...values.flatMap((v) => [(v >>> 8) & 255, v & 255]));
}
function u32(values: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(values.length * 4);
  const view = new DataView(out.buffer);
  for (let i = 0; i < values.length; i++) view.setInt32(i * 4, values[i]! | 0);
  return out;
}
const ascii = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const body = join(parts);
  return join([u32([body.length + 8]), ascii(type), body]);
}

/** A box that starts with a version and flags */
function fullBox(type: string, version: number, flags: number, ...parts: Uint8Array[]): Uint8Array {
  return box(type, u32([(version << 24) | flags]), ...parts);
}

const NO_ROTATION = u32([0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000]);

/** Wraps H.264 pictures into an MP4 file without sound, ready to play while it downloads. */
export function writeMp4({ width, height, fps, description, samples }: Mp4Movie): Uint8Array {
  if (samples.length === 0) throw new RangeError('A video needs at least one frame');
  const timescale = fps * FRAME_TICKS;
  const duration = samples.length * FRAME_TICKS;

  const avc1 = box(
    'avc1',
    u32([0]),
    u16(0, 1, 0, 0),
    u32([0, 0, 0]),
    u16(width, height),
    u32([72 << 16, 72 << 16, 0]),
    u16(1),
    new Uint8Array(32),
    u16(24, 0xffff),
    box('avcC', description),
    // Rec. 709 colors in the usual range, which is what browsers encode
    box('colr', ascii('nclx'), u16(1, 1, 1), u8(0)),
  );
  const keys = samples.flatMap((s, i) => (s.isKey ? [i + 1] : []));
  const isReordered = samples.some((s, i) => s.index !== i);
  const tables = (firstByte: number) =>
    box(
      'stbl',
      fullBox('stsd', 0, 0, u32([1]), avc1),
      fullBox('stts', 0, 0, u32([1, samples.length, FRAME_TICKS])),
      fullBox('stss', 0, 0, u32([keys.length, ...keys])),
      ...(isReordered
        ? [
            fullBox(
              'ctts',
              1,
              0,
              u32([samples.length]),
              u32(samples.flatMap((s, i) => [1, (s.index - i) * FRAME_TICKS])),
            ),
          ]
        : []),
      fullBox('stsc', 0, 0, u32([1, 1, samples.length, 1])),
      fullBox('stsz', 0, 0, u32([0, samples.length]), u32(samples.map((s) => s.data.length))),
      fullBox('stco', 0, 0, u32([1, firstByte])),
    );

  const header = (firstByte: number) =>
    box(
      'moov',
      fullBox(
        'mvhd',
        0,
        0,
        u32([0, 0, timescale, duration, 0x10000]),
        u16(0x0100, 0),
        u32([0, 0]),
        NO_ROTATION,
        new Uint8Array(24),
        u32([2]),
      ),
      box(
        'trak',
        fullBox(
          'tkhd',
          0,
          3,
          u32([0, 0, 1, 0, duration, 0, 0]),
          u16(0, 0, 0, 0),
          NO_ROTATION,
          u32([width << 16, height << 16]),
        ),
        box(
          'mdia',
          fullBox('mdhd', 0, 0, u32([0, 0, timescale, duration]), u16(0x55c4, 0)),
          fullBox('hdlr', 0, 0, u32([0]), ascii('vide'), u32([0, 0, 0]), ascii('Video\0')),
          box(
            'minf',
            fullBox('vmhd', 0, 1, u16(0, 0, 0, 0)),
            box('dinf', fullBox('dref', 0, 0, u32([1]), fullBox('url ', 0, 1))),
            tables(firstByte),
          ),
        ),
      ),
    );

  const start = box('ftyp', ascii('isom'), u32([512]), ascii('isomiso2avc1mp41'));
  // The header's length does not depend on the position it holds.
  const firstByte = start.length + header(0).length + 8;
  return join([start, header(firstByte), box('mdat', ...samples.map((s) => s.data))]);
}
