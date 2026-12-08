// Entry for the existing unit runner (scripts/run.mjs): one import per share-preview test file.
// Importing here also puts every pure share module under the scripts typecheck.
import '../share/url-safety.test'
import '../share/code/policy.test'
import '../share/code/lines.test'
import '../share/code/anchors.test'
import '../share/code/languages.test'
import '../share/code/bidi.test'
import '../share/code/highlight-protocol.test'
import '../share/code/highlight-adapter.test'
