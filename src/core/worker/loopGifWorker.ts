import { encodeLoopGif, type LoopGifRequest, type LoopGifResponse } from './loopGif';

/** The project compiles against the DOM lib, where `self` would be a window. */
declare const self: {
  onmessage: ((event: MessageEvent<LoopGifRequest>) => void) | null;
  postMessage(response: LoopGifResponse, transfer: Transferable[]): void;
};

self.onmessage = ({ data }) => {
  try {
    const bytes = encodeLoopGif(data);
    self.postMessage({ ok: true, bytes }, [bytes.buffer as ArrayBuffer]);
  } catch (error) {
    self.postMessage(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      [],
    );
  }
};
