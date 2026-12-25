export function selectBestVideoMimeType(): string | null {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return null;
  }
  return ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
    .find(type => MediaRecorder.isTypeSupported(type)) ?? null;
}

export function isWebMRecordingSupported(): boolean {
  return typeof HTMLCanvasElement !== 'undefined'
    && typeof HTMLCanvasElement.prototype.captureStream === 'function'
    && selectBestVideoMimeType() !== null;
}

interface Recording {
  recorder: MediaRecorder;
  result: Promise<Blob>;
  finish: (error?: unknown) => void;
}

export class CanvasVideoRecorder {
  private session?: Recording;

  get isRecording(): boolean {
    return this.session?.recorder.state === 'recording';
  }

  start(canvas: HTMLCanvasElement, options: { fps?: number; videoBitsPerSecond?: number } = {}): void {
    if (this.session) throw new Error('Previous recording has not finished');
    const mimeType = selectBestVideoMimeType();
    if (!mimeType || typeof canvas.captureStream !== 'function') {
      throw new Error('WebM canvas recording is unavailable');
    }

    const stream = canvas.captureStream(options.fps ?? 30);
    const release = () => stream.getTracks().forEach(track => track.stop());
    try {
      const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: options.videoBitsPerSecond });
      const chunks: Blob[] = [];
      let finish!: Recording['finish'];
      const result = new Promise<Blob>((resolve, reject) => {
        finish = error => {
          recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
          release();
          if (this.session?.recorder === recorder) this.session = undefined;
          if (error) reject(error);
          else resolve(new Blob(chunks, { type: recorder.mimeType || mimeType }));
        };
      });
      // A device error or cancellation may occur before anyone awaits stop().
      void result.catch(() => {});
      recorder.ondataavailable = event => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onerror = event => finish('error' in event ? event.error : new Error('WebM recording failed'));
      recorder.onstop = () => finish();
      this.session = { recorder, finish, result };
      recorder.start();
    } catch (error) {
      this.session = undefined;
      release();
      throw error;
    }
  }

  async stop(): Promise<Blob> {
    const session = this.session;
    if (!session) throw new Error('No active recording');
    try {
      if (session.recorder.state !== 'inactive') session.recorder.stop();
    } catch (error) {
      session.finish(error);
    }
    return session.result;
  }

  cancel(): void {
    const session = this.session;
    if (!session) return;
    try {
      if (session.recorder.state !== 'inactive') session.recorder.stop();
    } finally {
      session.finish(new DOMException('Recording cancelled', 'AbortError'));
    }
  }
}
