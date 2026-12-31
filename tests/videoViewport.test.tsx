import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { VideoViewport, type VideoViewportProps } from '../src/glow/VideoViewport';

const video = { videoWidth: 640, videoHeight: 480 } as HTMLVideoElement;

const base: VideoViewportProps = {
  videoElement: video,
  kind: 'video-file',
  zoom: 'fit',
  isPlaying: true,
  onTogglePlay: () => undefined,
  currentTime: 3.4,
  duration: 10.2,
  onSeek: () => undefined,
  isLooping: true,
  onToggleLoop: () => undefined,
  renderFrame: () => null,
  label: 'Atkinson (Mac 1-Bit)',
};

/** Markup before the first frame is drawn; drawing itself needs a browser. */
function markup(overrides: Partial<VideoViewportProps> = {}): string {
  return renderToStaticMarkup(<VideoViewport {...base} {...overrides} />);
}

function buttons(html: string) {
  return [...html.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)].map(([, attrs, text]) => ({
    text,
    disabled: /\sdisabled=""/.test(attrs!),
    pressed: /aria-pressed="(\w+)"/.exec(attrs!)?.[1],
  }));
}

function slider(html: string): string | undefined {
  return /<input[^>]*type="range"[^>]*>/.exec(html)?.[0];
}

describe('VideoViewport markup', () => {
  for (const isPlaying of [true, false]) {
    for (const isLooping of [true, false]) {
      it(`video file: play, scrub and loop controls (playing ${isPlaying}, looping ${isLooping})`, () => {
        const html = markup({ isPlaying, isLooping });
        expect(buttons(html)).toEqual([
          { text: isPlaying ? 'Pause' : 'Play', disabled: false, pressed: undefined },
          { text: 'Loop', disabled: false, pressed: String(isLooping) },
        ]);
        expect(slider(html)).toContain('max="10.2"');
        expect(slider(html)).toContain('value="3.4"');
        expect(slider(html)).not.toContain('disabled');
        expect(html).toContain('VIDEO · 00:03 / 00:10');
        expect(html).toContain('00:03.4');
        expect(html).not.toContain('LIVE WEBCAM');
      });

      it(`webcam: only play/pause (playing ${isPlaying}, looping ${isLooping})`, () => {
        const html = markup({ kind: 'webcam', isPlaying, isLooping });
        expect(buttons(html)).toEqual([
          { text: isPlaying ? 'Pause' : 'Play', disabled: false, pressed: undefined },
        ]);
        expect(slider(html)).toBeUndefined();
        expect(html).toContain('LIVE WEBCAM');
        expect(html).not.toContain('VIDEO ·');
      });
    }
  }

  it.each(['video-file', 'webcam'] as const)('disables every %s control without a video', (kind) => {
    const html = markup({ kind, videoElement: null });
    expect(buttons(html).length).toBeGreaterThan(0);
    for (const button of buttons(html)) expect(button.disabled).toBe(true);
    if (kind === 'video-file') expect(slider(html)).toContain('disabled');
    expect(html).toContain('NO SIGNAL');
  });

  it.each([Number.NaN, Infinity, 0])('cannot scrub a video of unknown length (%d)', (duration) => {
    const html = markup({ duration });
    expect(slider(html)).toContain('disabled');
    expect(html).toContain('/ --:--');
    expect(html).not.toMatch(/NaN|Infinity/);
  });

  it('shows the label and draws hard-edged pixels', () => {
    const html = markup({ label: 'Bayer 8×8 · holiday <clip>.mp4' });
    expect(html).toContain('Bayer 8×8 · holiday &lt;clip&gt;.mp4');
    expect(html).toMatch(/<canvas[^>]*image-rendering:pixelated/);
  });
});
