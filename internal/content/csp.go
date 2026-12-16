package content

import (
	"strings"

	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/review"
	"github.com/mrRedSun/redrop/internal/webcontract"
)

// Content-Security-Policy profiles of redrop's own pages (docs/design/
// share-frontend.md, "Go templates, embedding, and CSP"). Every profile
// starts from default-src 'none' and adds only what its page kind loads: the
// exact manifest URLs of its share entry, one stylesheet among them, and the
// endpoints its features call. No profile allows 'unsafe-inline', 'self' for
// scripts or styles, a directory, a path wildcard or a nonce. The one host
// wildcard is a neutral page's stylesheet on an artifact host, whose exact
// path is listed on every artifact host (pages.artifactHosts) so that misses
// stay identical on all of them.

// csp builds one policy, directive by directive.
type csp []string

func newCSP() csp { return csp{"default-src 'none'"} }

// add appends a directive; one without sources is left out, so a page that
// loads no script gets no script-src at all.
func (c csp) add(name string, sources ...string) csp {
	if len(sources) == 0 {
		return c
	}
	return append(c, name+" "+strings.Join(sources, " "))
}

// entry adds a share entry's exact scripts and stylesheets on origin, lazy
// chunks included. Without a build (offline administration) it adds none.
func (c csp) entry(origin string, e ui.Entry) csp {
	return c.add("script-src", exact(origin, e.Scripts)...).add("style-src", exact(origin, e.Styles)...)
}

func (c csp) String() string { return strings.Join(c, "; ") }

// exact lists URL paths as CSP sources on origin, one full URL each, never
// 'self', a directory or a path wildcard. Paths come from a validated
// manifest or are constants, so none can end a source or a directive.
func exact(origin string, paths []string) []string {
	out := make([]string, 0, len(paths))
	for _, path := range paths {
		out = append(out, origin+path)
	}
	return out
}

// Sources shared by several profiles.
const (
	srcSelf = "'self'"
	srcNone = "'none'"
)

// neutralPolicy is the policy of a card page that shows text only: the
// apex (with its optional theme entry), messages, misses and listings. e is
// the page entry, or only its stylesheet on pages that run no script.
// ancestors is who may frame the page.
func neutralPolicy(origin string, e ui.Entry, ancestors string) string {
	return newCSP().entry(origin, e).
		add("img-src", srcSelf).
		add("form-action", srcNone).
		add("base-uri", srcNone).
		add("frame-ancestors", ancestors).String()
}

// gatePolicy is the gate's: the gate entry, which keeps the link's fragment
// through Open, and a form posting to this origin.
func gatePolicy(origin string, e ui.Entry, ancestors string) string {
	return newCSP().entry(origin, e).
		add("img-src", srcSelf).
		add("form-action", srcSelf).
		add("base-uri", srcNone).
		add("frame-ancestors", ancestors).String()
}

// filePolicy is the file page's: the file entry with its lazy media chunk,
// the previewed file on this origin (an image, media or a framed PDF), and
// the feedback endpoint when the form is shown.
func filePolicy(origin string, e ui.Entry, feedback bool, ancestors string) string {
	c := newCSP().entry(origin, e).
		add("img-src", srcSelf).
		add("media-src", srcSelf).
		add("frame-src", srcSelf)
	if feedback {
		c = c.add("connect-src", origin+webcontract.FeedbackPath)
	}
	return c.add("form-action", srcNone).
		add("base-uri", srcNone).
		add("frame-ancestors", ancestors).String()
}

// framePolicy is the plaintext viewer page's: the frame entry, a frame that
// may navigate anywhere a link takes it (frame-src also governs frame
// navigation), and connect-src naming exactly the enabled endpoints. The
// viewer is never framed.
func framePolicy(origin string, e ui.Entry, navigable string, connect []string) string {
	return newCSP().entry(origin, e).
		add("img-src", srcSelf).
		add("frame-src", srcSelf, navigable).
		add("connect-src", connect...).
		add("form-action", srcNone).
		add("base-uri", srcNone).
		add("frame-ancestors", srcNone).String()
}

// encryptedPolicy is the end-to-end encrypted viewer page's: the frame
// policy with the encrypted entry, connect-src naming the version space the
// entry checks (and feedback when enabled), and worker-src naming exactly
// the decrypting worker's stable registration URL.
func encryptedPolicy(origin string, e ui.Entry, navigable string, connect []string) string {
	return newCSP().entry(origin, e).
		add("img-src", srcSelf).
		add("frame-src", srcSelf, navigable).
		add("connect-src", connect...).
		add("worker-src", origin+webcontract.E2EWorkerPath).
		add("form-action", srcNone).
		add("base-uri", srcNone).
		add("frame-ancestors", srcNone).String()
}

// browsePolicy is the code browser's: the browse entry with its lazy
// sanitizer chunk, worker-src naming exactly its dedicated workers and their
// static imports (a module worker's static graph is fetched under the page's
// policy), the snapshot's images on this origin for rendered Markdown, and
// connect-src naming the two typed preview prefixes, and feedback when the
// form is shown.
func browsePolicy(origin string, e ui.Entry, feedback bool, ancestors string) string {
	connect := []string{origin + webcontract.BrowsePath, origin + webcontract.SourcePath}
	if feedback {
		connect = append(connect, origin+webcontract.FeedbackPath)
	}
	return newCSP().entry(origin, e).
		add("img-src", srcSelf).
		add("worker-src", exact(origin, e.Workers)...).
		add("connect-src", connect...).
		add("form-action", srcNone).
		add("base-uri", srcNone).
		add("frame-ancestors", ancestors).String()
}

// encryptedBrowsePolicy is the encrypted code browser's: the encrypted
// browse entry with its lazy sanitizer chunk, worker-src naming exactly the
// preview workers and their static imports, and connect-src naming only the
// version space, where the page fetches ciphertext objects by their opaque
// names. It has no feedback endpoint (feedback would carry a plaintext
// path), no frame and no service worker, and it is never framed, like the
// encrypted viewer: its navigation guard keeps the page's own address.
func encryptedBrowsePolicy(origin string, e ui.Entry) string {
	return newCSP().entry(origin, e).
		add("img-src", srcSelf).
		add("worker-src", exact(origin, e.Workers)...).
		add("connect-src", origin+webcontract.VersionsPath).
		add("form-action", srcNone).
		add("base-uri", srcNone).
		add("frame-ancestors", srcNone).String()
}

// reviewPolicy is a review guide's page: the review entry with its lazy
// chunks, the review stylesheet, worker-src naming exactly the preview
// workers and their static imports, font-src naming exactly the fonts its
// stylesheet names, and connect-src naming the two members and, on the
// current round's page only, the two review endpoints. Members are exact
// paths: a source expression has no query, so the page's ?redrop-version
// pin is not part of it. Its only images are redrop's icons
// (img-src names exactly the three the layout links); it has no frame or
// form, and it is never framed.
func reviewPolicy(origin string, e ui.Entry, writable bool) string {
	connect := []string{origin + "/" + review.DiffMember, origin + "/" + review.GuideMember}
	if writable {
		connect = append(connect, origin+webcontract.ReviewEventsPath, origin+webcontract.ReviewStatePath)
	}
	icons := []string{serverIcons + "apple-touch-icon.png", serverIcons + "favicon.ico", serverIcons + "favicon.svg"}
	return newCSP().entry(origin, e).
		add("font-src", exact(origin, e.Fonts)...).
		add("img-src", exact(origin, icons)...).
		add("worker-src", exact(origin, e.Workers)...).
		add("connect-src", connect...).
		add("form-action", srcNone).
		add("base-uri", srcNone).
		add("frame-ancestors", srcNone).String()
}

// marketingPolicy is the product landing page's on the content apex
// (REDROP_MARKETING_PAGE): the marketing entry and its imports,
// its stylesheet, font-src naming exactly the fonts that stylesheet names,
// and img-src naming exactly the three root icons the page links. It
// fetches nothing else, has no form, and is never framed.
func marketingPolicy(origin string, e ui.Entry) string {
	return newCSP().entry(origin, e).
		add("font-src", exact(origin, e.Fonts)...).
		add("img-src", exact(origin, apexIcons)...).
		add("form-action", srcNone).
		add("base-uri", srcNone).
		add("frame-ancestors", srcNone).String()
}

// apexIcons are the root icon paths the content apex serves and its
// marketing page links.
var apexIcons = []string{"/apple-touch-icon.png", "/favicon.ico", "/favicon.svg"}

// intakePolicy is the policy of the key intake page on the app origin and
// of its helper on an artifact origin: one exact script and one exact
// stylesheet, never framed.
func intakePolicy(script string, styles []string) string {
	return newCSP().
		add("script-src", script).
		add("style-src", styles...).
		add("form-action", srcNone).
		add("base-uri", srcNone).
		add("frame-ancestors", srcNone).String()
}
