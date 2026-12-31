import { SliderRow } from './SliderRow';

interface CropSliderProps {
  /** Which way the picture is cut */
  side: 'sideways' | 'upright';
  /** 0 keeps the left or top, 1 the right or bottom */
  position: number;
  onChange: (position: number) => void;
}

export function CropSlider({ side, position, onChange }: CropSliderProps) {
  const [start, end] = side === 'sideways' ? ['left', 'right'] : ['up', 'down'];
  const away = Math.round(Math.abs(position - 0.5) * 200);
  return (
    <SliderRow
      label="Crop Position"
      display={away === 0 ? 'Center' : `${away}% ${position < 0.5 ? start : end}`}
      value={position}
      min={0}
      max={1}
      step={0.05}
      onChange={onChange}
    />
  );
}
