import type { VideoStudio } from './useVideoStudio';
import { VideoViewport } from './VideoViewport';

interface VideoStageProps {
  video: VideoStudio;
  zoom: number | 'fit';
  label: string;
}

/** The open video with its player controls. Shows nothing until one is open. */
export function VideoStage({ video, zoom, label }: VideoStageProps) {
  if (!video.source) return null;
  return (
    <VideoViewport
      videoElement={video.source.element}
      kind={video.source.kind}
      zoom={zoom}
      isPlaying={video.isPlaying}
      onTogglePlay={video.togglePlay}
      currentTime={video.time}
      duration={video.duration}
      onSeek={video.seek}
      isLooping={video.isLooping}
      onToggleLoop={video.toggleLoop}
      renderFrame={video.renderFrame}
      canvasRef={video.canvasRef}
      onMetrics={video.setMetrics}
      label={label}
    />
  );
}
