import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GlowApp } from '../src/glow/GlowApp';

const titles = (html: string) =>
  [...html.matchAll(/class="section-header"><span>([^<]+)/g)].map((m) => m[1]);

describe('Things That Glow', () => {
  const html = renderToStaticMarkup(<GlowApp />);

  it('puts light and color before the engine settings', () => {
    expect(titles(html)).toEqual([
      'Video',
      'Look',
      'Motion Light',
      'Glow',
      'Pre-Process',
      'Palette',
      'Gradient Map',
      'Algorithm',
      'Color Blocks',
    ]);
  });

  it('offers nothing to export until a video is open', () => {
    expect(html).toContain('Drop a video here');
    expect(html).not.toContain('Capture GIF');
    expect(html).not.toContain('Export PNG');
  });

  it('leaves out extracting colors, which needs a still picture', () => {
    expect(html).not.toContain('Auto Extract');
  });
});
