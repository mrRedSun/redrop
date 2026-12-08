// Entry for the unit runner (scripts/run.mjs): one import per share viewer
// test file. The frame, feedback and live suites are the legacy viewer.js VM
// tests ported to the typed modules; the encrypted viewer's legacy script
// keeps its own suite (viewer-e2e.test.ts).
import '../share/page-data.test'
import '../share/gate/fragment.test'
import '../share/panel/panel.test'
import '../share/frame/follow.test'
import '../share/feedback/form.test'
import '../share/live/live.test'
import '../share/transport/transport.test'
import '../share/media/state.test'
import '../share/media/player.test'
