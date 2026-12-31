import { pickFrameRate } from '../core/media/videoShape';

const FRAMES = 14;
const TIMEOUT_MS = 1500;

/** Plays a moment of the video and counts its frames. Browsers do not say how many there are. */
export async function measureFrameRate(video: HTMLVideoElement): Promise<number> {
  if (!('requestVideoFrameCallback' in video)) return pickFrameRate([]);
  const gaps: number[] = [];
  let last: number | null = null;
  let isDone = false;
  await new Promise<void>((resolve) => {
    const stop = () => {
      isDone = true;
      resolve();
    };
    const timer = setTimeout(stop, TIMEOUT_MS);
    const onFrame = (_: number, { mediaTime }: VideoFrameCallbackMetadata) => {
      if (isDone) return;
      if (last !== null) gaps.push(mediaTime - last);
      last = mediaTime;
      if (gaps.length >= FRAMES) {
        clearTimeout(timer);
        stop();
      } else {
        video.requestVideoFrameCallback(onFrame);
      }
    };
    video.requestVideoFrameCallback(onFrame);
    if (video.ended || video.duration - video.currentTime < 1) video.currentTime = 0;
    void video.play().catch(stop);
  });
  return pickFrameRate(gaps);
}
