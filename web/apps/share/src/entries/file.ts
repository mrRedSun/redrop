// Entry for redrop's file page: the info panel (when shown) and, on media
// previews only, the lazily loaded media player. Without JS, or if the media
// chunk fails, the page keeps its native preview and controls.
import '../styles/pages/file.css'
import { browserTimers } from '@redrop/render-workers/lifecycle'
import { decodeMedia } from '../page-data.ts'
import { browserPanelEnv, mountPanelFeatures } from '../panel/index.ts'

const panel = mountPanelFeatures(document, null, browserPanelEnv())
const media = decodeMedia(document)
if (media) {
  import('../media/index.ts')
    .then(({ mountMedia }) => mountMedia(media, { win: window, timers: browserTimers, panel: panel.toggle }))
    .catch(() => {
      // The native preview and controls remain.
    })
}
