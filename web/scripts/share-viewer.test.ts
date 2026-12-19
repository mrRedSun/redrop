// Entry for the unit runner (scripts/run.mjs): one import per share viewer
// test file. The frame, feedback and live suites are the legacy viewer.js VM
// tests ported to the typed modules; the encrypted viewer has its own suite
// (security-core/viewer.test.ts).
import '../apps/share/src/page-data.test'
import '../apps/share/src/gate/fragment.test'
import '../apps/share/src/panel/panel.test'
import '../apps/share/src/frame/follow.test'
import '../apps/share/src/feedback/form.test'
import '../apps/share/src/live/live.test'
import '../apps/share/src/transport/transport.test'
import '../apps/share/src/media/state.test'
import '../apps/share/src/media/player.test'
