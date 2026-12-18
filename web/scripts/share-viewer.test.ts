// Entry for the unit runner (scripts/run.mjs): one import per share viewer
// test file. The frame, feedback and live suites are the legacy viewer.js VM
// tests ported to the typed modules; the encrypted viewer has its own suite
// (security-core/viewer.test.ts).
import '../packages/share-core/src/page-data.test'
import '../packages/share-core/src/gate/fragment.test'
import '../packages/share-core/src/panel/panel.test'
import '../packages/share-core/src/frame/follow.test'
import '../packages/share-core/src/feedback/form.test'
import '../packages/share-core/src/live/live.test'
import '../packages/share-core/src/transport/transport.test'
import '../packages/share-core/src/media/state.test'
import '../packages/share-core/src/media/player.test'
