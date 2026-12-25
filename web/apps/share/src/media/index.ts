// The file page's media enhancement: sizing modes for images, video and
// audio, image pan/zoom, and the audio/video player. Loaded lazily by the
// file entry, only on pages with a media preview.
import { mount, type Dispose } from '@redrop/render-workers/lifecycle'
import type { MediaPageData } from '../page-data.ts'
import { mountImage } from './image.ts'
import { mountLayout } from './layout.ts'
import { mountPlayer, type PlayerEnv } from './player.ts'

// A failure part way through is undone, leaving the native preview.
export function mountMedia(data: MediaPageData, env: PlayerEnv): Dispose {
  return mount(scope => {
    const layout = mountLayout(data, env.win)
    scope.add(layout.dispose)
    const media = data.preview.querySelector('img,video,audio')
    if (media instanceof HTMLImageElement) scope.add(mountImage(data, media, layout))
    else if (media instanceof HTMLMediaElement) scope.add(mountPlayer(data, media, layout, env))
  })
}
