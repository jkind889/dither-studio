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
  settled: boolean;
  finish: (error?: unknown) => void;
}

export class CanvasVideoRecorder {
  private session?: Recording;

  get isRecording(): boolean {
    return this.session !== undefined
      && !this.session.settled
      && this.session.recorder.state === 'recording';
  }

  start(canvas: HTMLCanvasElement, options: { fps?: number; videoBitsPerSecond?: number } = {}): void {
    if (this.session && !this.session.settled) {
      throw new Error('Previous recording has not finished');
    }
    const mimeType = selectBestVideoMimeType();
    if (!mimeType || typeof canvas.captureStream !== 'function') {
      throw new Error('WebM canvas recording is unavailable');
    }

    const stream = canvas.captureStream(options.fps ?? 30);
    const release = () => stream.getTracks().forEach(track => track.stop());
    try {
      const recorder = new MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: options.videoBitsPerSecond,
      });
      const chunks: Blob[] = [];
      let pendingError: unknown;
      let finish!: Recording['finish'];
      let sessionRef!: Recording;

      const result = new Promise<Blob>((resolve, reject) => {
        finish = error => {
          if (sessionRef.settled) return;
          sessionRef.settled = true;
          recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
          release();
          const finalError = error ?? pendingError;
          if (finalError !== undefined) {
            reject(finalError);
            return;
          }
          const blob = new Blob(chunks, { type: recorder.mimeType || mimeType });
          if (blob.size === 0) {
            reject(new Error('No frames were captured'));
            return;
          }
          resolve(blob);
        };
      });

      // Prevent unhandled rejections if the recorder stops or fails before stop() is called.
      void result.catch(() => {});

      recorder.ondataavailable = event => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      recorder.onerror = event => {
        const err = ('error' in event && event.error) ? event.error : new Error('WebM recording failed');
        pendingError = err;
        if (recorder.state === 'inactive') {
          finish(err);
        }
      };
      recorder.onstop = () => finish();

      sessionRef = { recorder, finish, result, settled: false };
      this.session = sessionRef;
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
      if (!session.settled && session.recorder.state !== 'inactive') {
        session.recorder.stop();
      }
    } catch (error) {
      session.finish(error);
    }
    try {
      return await session.result;
    } finally {
      if (this.session === session) this.session = undefined;
    }
  }

  cancel(): void {
    const session = this.session;
    if (!session) return;
    this.session = undefined;
    try {
      if (!session.settled && session.recorder.state !== 'inactive') {
        session.recorder.stop();
      }
    } finally {
      session.finish(new DOMException('Recording cancelled', 'AbortError'));
    }
  }
}
