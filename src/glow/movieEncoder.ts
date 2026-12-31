import { writeMp4, type Mp4Sample } from '../core/media/mp4';

/** Hard-edged dots fall apart when they are squeezed much more than this. */
const BITS_PER_SECOND = 16_000_000;
/** High profile, level 4: full HD at 30 frames per second */
const CODEC = 'avc1.640028';
const KEY_FRAME_SECONDS = 2;
/** Frames that may wait for the encoder, so that a slow one does not fill up the memory */
const MAX_WAITING = 4;

export const canEncodeMovies = () => typeof VideoEncoder !== 'undefined';

/** Turns pictures into an MP4, one at a time and as slowly as they come. */
export class MovieEncoder {
  private readonly samples: Mp4Sample[] = [];
  private description: Uint8Array | null = null;
  private failure: Error | null = null;
  private count = 0;
  private readonly encoder: VideoEncoder;

  constructor(
    private readonly width: number,
    private readonly height: number,
    readonly fps: number,
  ) {
    this.encoder = new VideoEncoder({
      output: (chunk, metadata) => {
        const { description } = metadata?.decoderConfig ?? {};
        if (description) {
          this.description = ArrayBuffer.isView(description)
            ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength).slice()
            : new Uint8Array(description.slice(0));
        }
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        const index = Math.round((chunk.timestamp * fps) / 1e6);
        this.samples.push({ data, isKey: chunk.type === 'key', index });
      },
      error: (error) => {
        this.failure = error;
      },
    });
    this.encoder.configure({
      codec: CODEC,
      width,
      height,
      framerate: fps,
      bitrate: BITS_PER_SECOND,
      avc: { format: 'avc' },
    });
  }

  /** The picture may be up to a pixel larger than the video, which leaves out its last line. */
  async add(picture: HTMLCanvasElement): Promise<void> {
    const { width, height } = this;
    const spare = [picture.width - width, picture.height - height];
    if (spare.some((s) => s < 0 || s > 1)) {
      throw new Error('the picture changed size while it was being saved.');
    }
    const at = (index: number) => Math.round((index * 1e6) / this.fps);
    const frame = new VideoFrame(picture, {
      timestamp: at(this.count),
      duration: at(1),
      alpha: 'discard',
      visibleRect: { x: 0, y: 0, width, height },
    });
    try {
      this.check();
      this.encoder.encode(frame, {
        keyFrame: this.count % (this.fps * KEY_FRAME_SECONDS) === 0,
      });
      this.count++;
    } finally {
      frame.close();
    }
    while (this.encoder.encodeQueueSize > MAX_WAITING && !this.failure) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    this.check();
  }

  async finish(): Promise<Blob> {
    this.check();
    await this.encoder.flush();
    this.check();
    this.cancel();
    if (!this.description) throw new Error('The encoder did not describe its video.');
    const { width, height, fps, description, samples } = this;
    const bytes = writeMp4({ width, height, fps, description, samples });
    return new Blob([bytes.buffer as ArrayBuffer], { type: 'video/mp4' });
  }

  cancel(): void {
    if (this.encoder.state !== 'closed') this.encoder.close();
  }

  private check(): void {
    if (this.failure) throw this.failure;
  }
}
