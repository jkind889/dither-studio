import { GIF_BURST_FRAMES, type VideoStudio } from './useVideoStudio';

/** Saves the playing video, for the top bar */
export function VideoExportButtons({ video }: { video: VideoStudio }) {
  return (
    <>
      <button
        type="button"
        className={`btn ${video.gifProgress !== null ? 'active' : ''}`}
        title={
          video.gifProgress
            ? 'Stop and discard this GIF'
            : video.source?.kind === 'video-file'
              ? 'Save one full loop of the video as an animated GIF'
              : `Save the next ${GIF_BURST_FRAMES} frames as an animated GIF`
        }
        disabled={video.isSavingGif || video.isRecordingWebM}
        onClick={video.captureGif}
      >
        {video.isSavingGif
          ? 'Saving GIF'
          : video.gifProgress
            ? `GIF ${video.gifProgress.done}/${video.gifProgress.total}`
            : 'Capture GIF'}
      </button>
      <button
        type="button"
        className={`btn ${video.isRecordingWebM ? 'danger' : 'primary'}`}
        disabled={!video.webmAvailable || video.gifProgress !== null}
        title={
          video.webmAvailable
            ? 'Record live dithered canvas to WebM video'
            : 'WebM recording is not supported in this browser'
        }
        onClick={() => void video.toggleRecording()}
      >
        {video.isRecordingWebM ? 'Stop WebM' : 'Record WebM'}
      </button>
    </>
  );
}
