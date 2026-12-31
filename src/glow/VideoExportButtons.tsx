import { GIF_BURST_FRAMES, type VideoStudio } from './useVideoStudio';

/** Saves the playing video, for the top bar */
export function VideoExportButtons({ video }: { video: VideoStudio }) {
  const isFile = video.source?.kind === 'video-file';
  const { movieProgress } = video;
  const isBusy = movieProgress !== null || video.gifProgress !== null || video.isSavingGif;
  return (
    <>
      <button
        type="button"
        className={`btn ${video.gifProgress !== null ? 'active' : ''}`}
        title={
          video.gifProgress
            ? 'Stop and discard this GIF'
            : isFile
              ? 'Save one full loop of the video as an animated GIF'
              : `Save the next ${GIF_BURST_FRAMES} frames as an animated GIF`
        }
        disabled={video.isSavingGif || video.isRecordingWebM || movieProgress !== null}
        onClick={video.captureGif}
      >
        {video.isSavingGif
          ? 'Saving GIF'
          : video.gifProgress
            ? `GIF ${video.gifProgress.done}/${video.gifProgress.total}`
            : 'Capture GIF'}
      </button>
      {isFile && video.movieAvailable ? (
        <button
          type="button"
          className={`btn ${movieProgress ? 'danger' : 'primary'}`}
          title={
            movieProgress
              ? 'Stop and discard this MP4'
              : 'Save the whole video as an MP4 for Instagram and phones. It has no sound.'
          }
          disabled={!movieProgress && (isBusy || video.isRecordingWebM)}
          onClick={() => void video.captureMovie()}
        >
          {movieProgress
            ? `Stop MP4 ${movieProgress.total ? Math.floor((movieProgress.done / movieProgress.total) * 100) : 0}%`
            : 'Save MP4'}
        </button>
      ) : (
        <button
          type="button"
          className={`btn ${video.isRecordingWebM ? 'danger' : 'primary'}`}
          disabled={!video.webmAvailable || isBusy}
          title={
            video.webmAvailable
              ? 'Record live dithered canvas to WebM video'
              : 'WebM recording is not supported in this browser'
          }
          onClick={() => void video.toggleRecording()}
        >
          {video.isRecordingWebM ? 'Stop WebM' : 'Record WebM'}
        </button>
      )}
    </>
  );
}
