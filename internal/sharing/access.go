package sharing

import (
	"context"
	"errors"
	"os"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/internal/domain"
	"github.com/mrRedSun/redrop/internal/ids"
	"github.com/mrRedSun/redrop/internal/security"
	"github.com/mrRedSun/redrop/internal/store"
)

const (
	seenWindow    = 30 * time.Minute
	previewWindow = 30 * time.Minute
	lockThreshold = 50 // wrong passwords per artifact per hour before lockout
)

// Visitor is an anonymous client of a shared link.
type Visitor struct {
	Network   string // rate-limit key: the address, IPv6 grouped by /64 (netutil.Network)
	Country   string
	UserAgent string
}

var previewBotRE = regexp.MustCompile(`(?i)(bot\b|bot/|crawler|spider|facebookexternalhit|slack|discord|telegram|whatsapp|twitter|skype|linkedin|embedly|vkshare|pinterest|redditbot|mastodon|iframely|outlook|teams|google-?(read|page|structured)|bingpreview|preview)`)

// IsLinkPreview reports whether the client is a chat/social link unfurler.
func (v Visitor) IsLinkPreview() bool { return previewBotRE.MatchString(v.UserAgent) }

// Label is a coarse, non-identifying client description for the access log.
func (v Visitor) Label() string {
	ua := v.UserAgent
	l := strings.ToLower(ua)
	if ua == "" {
		return "unknown"
	}
	if v.IsLinkPreview() {
		for _, n := range []string{"Telegram", "Slack", "Discord", "WhatsApp", "Twitter", "facebook", "LinkedIn", "Skype", "Teams", "Google", "Bing"} {
			if strings.Contains(l, strings.ToLower(n)) {
				return n + " link preview"
			}
		}
		return "link preview bot"
	}
	switch {
	case strings.HasPrefix(l, "curl/"):
		return "curl"
	case strings.HasPrefix(l, "wget"):
		return "wget"
	case strings.HasPrefix(l, "redrop/"):
		return "redrop CLI"
	case strings.Contains(l, "python"):
		return "Python"
	}
	browser := "other"
	switch {
	case strings.Contains(l, "edg/"):
		browser = "Edge"
	case strings.Contains(l, "opr/") || strings.Contains(l, "opera"):
		browser = "Opera"
	case strings.Contains(l, "firefox/"):
		browser = "Firefox"
	case strings.Contains(l, "chrome/") || strings.Contains(l, "crios/"):
		browser = "Chrome"
	case strings.Contains(l, "safari/"):
		browser = "Safari"
	}
	for _, o := range []struct{ needle, name string }{{"iphone", "iOS"}, {"ipad", "iOS"}, {"android", "Android"}, {"mac os", "macOS"}, {"windows", "Windows"}, {"linux", "Linux"}} {
		if strings.Contains(l, o.needle) {
			return browser + " on " + o.name
		}
	}
	return browser
}

// Lookup finds an artifact by its secret slug for serving it. The artifact
// lacks the totals over all retained versions (store.ArtifactForServing).
func (s *Access) Lookup(ctx context.Context, slug string) (*store.Artifact, error) {
	return s.lookup(ctx, slug)
}

func (s *core) lookup(ctx context.Context, slug string) (*store.Artifact, error) {
	if !ids.ValidSlug(slug) {
		return nil, apperr.NotFound("not found")
	}
	a, err := s.db.Artifacts().ArtifactForServing(ctx, slug)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil, apperr.NotFound("not found")
		}
		// Not a miss: the database failed. Callers answer the same neutral
		// error for every slug and spend no miss budget on it.
		return nil, apperr.Internal(err)
	}
	return a, nil
}

// recordView writes the access log and counters. A failure is logged and
// never refuses the visitor: the log is bookkeeping, not an access check.
func (s *Access) recordView(ctx context.Context, artifactID, outcome string, v Visitor) {
	if err := s.db.Views().RecordView(ctx, artifactID, outcome, v.Country, v.Label()); err != nil {
		s.log.Error("record view", "artifact", artifactID, "outcome", outcome, "error", err)
	}
}

// Gated reports whether visitors must pass the Open/password page.
func Gated(a *store.Artifact) bool { return a.PasswordHash != "" || a.MaxViews > 0 }

// Grants are the signed cookie values a visitor presented.
type Grants struct {
	Visit   string
	Preview string
}

func grantPayload(a *store.Artifact, kind string) string {
	return a.ID + "|" + strconv.Itoa(a.AccessGen) + "|" + kind
}

// previewTokenPayload binds an owner preview link to the artifact and its
// access generation, so rotating or revoking invalidates outstanding links.
func previewTokenPayload(a *store.Artifact) string {
	return a.ID + "|" + strconv.Itoa(a.AccessGen)
}

func (s *Access) validGrant(signer *security.Signer, value string, a *store.Artifact, kind string) bool {
	p, ok := signer.Verify(value)
	return ok && p == grantPayload(a, kind)
}

// Decision is what to do with a request for artifact content.
type Decision int

const (
	Serve Decision = iota
	ServeOwnerPreview
	ShowGate
	ShowGone
)

// Decide applies lifecycle and gate rules. Grants are invalidated whenever
// the access generation changes (password change, rotation, revocation).
func (s *Access) Decide(a *store.Artifact, g Grants, now time.Time) Decision {
	status := a.Status(now)
	if status != domain.StatusRevoked && s.validGrant(s.sign.preview, g.Preview, a, "preview") {
		return ServeOwnerPreview
	}
	visit := s.validGrant(s.sign.access, g.Visit, a, "visit")
	switch {
	case status == domain.StatusRevoked || status == domain.StatusExpired:
		return ShowGone
	case status == domain.StatusExhausted && !visit:
		return ShowGone
	case Gated(a) && !visit:
		return ShowGate
	}
	return Serve
}

// Grant is a cookie value with its lifetime.
type Grant struct {
	Value string
	TTL   time.Duration
}

// RecordView counts an ungated document view at most once per seenWindow per
// browser. It returns the new de-duplication cookie, or nil.
func (s *Access) RecordView(ctx context.Context, a *store.Artifact, v Visitor, seen string) *Grant {
	if v.IsLinkPreview() {
		s.recordView(ctx, a.ID, store.OutcomePreview, v)
		return nil
	}
	if s.Seen(a, seen) {
		return nil
	}
	s.recordView(ctx, a.ID, store.OutcomeView, v)
	return &Grant{Value: s.sign.seen.Sign(a.ID, time.Now().Add(seenWindow)), TTL: seenWindow}
}

// Seen reports whether seen is a valid de-duplication cookie for a, i.e. the
// browser has viewed one of its pages within seenWindow.
func (s *Access) Seen(a *store.Artifact, seen string) bool {
	p, ok := s.sign.seen.Verify(seen)
	return ok && p == a.ID
}

// RecordGateImpression logs link-preview fetches of gated links.
func (s *Access) RecordGateImpression(ctx context.Context, a *store.Artifact, v Visitor) {
	if v.IsLinkPreview() {
		s.recordView(ctx, a.ID, store.OutcomePreview, v)
	}
}

// Open handles the gate: verifies the password (rate limited), consumes a
// view when limited, and returns a visit grant.
func (s *Access) Open(ctx context.Context, a *store.Artifact, v Visitor, password string) (*Grant, error) {
	if a.Status(time.Now()) != domain.StatusActive {
		return nil, apperr.Gone("this link is no longer available")
	}
	if a.PasswordHash != "" {
		// The view log keeps the count across restarts. Its failures age out
		// within the hour.
		if fails, _ := s.db.Views().RecentFailures(ctx, a.ID, time.Now().Add(-time.Hour)); fails >= lockThreshold {
			return nil, errLocked(time.Hour)
		}
		if err := s.unlock.admit(v.Network, a.ID); err != nil {
			return nil, err
		}
		if !s.unlock.checkPassword(a.PasswordHash, password) {
			s.recordView(ctx, a.ID, store.OutcomeBadPassword, v)
			return nil, apperr.Unauthorized("Wrong password.")
		}
		s.unlock.refund(a.ID)
	}
	window := s.cfg.Views.WindowPassword
	if a.MaxViews > 0 {
		window = s.cfg.Views.WindowLimited
		ok, err := s.db.Views().ConsumeView(ctx, a.ID, v.Country, v.Label())
		if err != nil {
			return nil, apperr.Internal(err)
		}
		if !ok {
			return nil, apperr.Gone("this link is no longer available")
		}
	} else {
		s.recordView(ctx, a.ID, store.OutcomeView, v)
	}
	return &Grant{Value: s.sign.access.Sign(grantPayload(a, "visit"), time.Now().Add(window)), TTL: window}, nil
}

// RedeemPreview exchanges an owner preview token for a preview cookie.
func (s *Access) RedeemPreview(a *store.Artifact, token string) (*Grant, bool) {
	p, ok := s.sign.preview.Verify(token)
	if !ok || p != previewTokenPayload(a) {
		return nil, false
	}
	return &Grant{Value: s.sign.preview.Sign(grantPayload(a, "preview"), time.Now().Add(previewWindow)), TTL: previewWindow}, true
}

// --- content resolution ---

// TargetKind is how a request path maps onto artifact content.
type TargetKind int

const (
	TargetNotFound TargetKind = iota
	TargetFile                // serve File
	TargetViewer              // file-kind landing page for File
	TargetListing             // directory listing of Dir
	TargetRedirect            // redirect to Location
)

type Target struct {
	Kind     TargetKind
	File     *store.File
	Dir      string // "" for root, else "dir/"
	Location string
}

// Snapshot addresses one version's content: everything ResolvePath and
// ListDir need. Old versions are just another Snapshot, so no other code
// knows versions exist.
type Snapshot struct {
	ArtifactID string
	Version    int
	Kind       domain.Kind
	Entry      string
	SPA        bool
	Size       int64
	Files      int
	Published  time.Time
	E2E        bool // end-to-end encrypted: its files are ciphertext objects
}

// CurrentSnapshot is a's current version.
func CurrentSnapshot(a *store.Artifact) Snapshot {
	return Snapshot{ArtifactID: a.ID, Version: a.CurrentVersion, Kind: a.Kind, Entry: a.Entry, SPA: a.SPA,
		Size: a.Size, Files: a.Files, Published: a.Published, E2E: a.CurrentE2E}
}

// snapshotAt returns retained version v of a (the current one when v is 0
// or the current number).
func (s *core) snapshotAt(ctx context.Context, a *store.Artifact, v int) (Snapshot, bool) {
	if v == 0 || v == a.CurrentVersion {
		return CurrentSnapshot(a), true
	}
	row, err := s.db.Artifacts().VersionAt(ctx, a.ID, v)
	if err != nil {
		return Snapshot{}, false
	}
	return Snapshot{ArtifactID: a.ID, Version: row.Number, Kind: row.Kind, Entry: row.Entry, SPA: row.SPA,
		Size: row.Size, Files: row.Files, Published: row.CreatedAt, E2E: row.E2E}, true
}

func (s *core) fileAt(ctx context.Context, snap Snapshot, p string) *store.File {
	f, err := s.db.Artifacts().FileAt(ctx, snap.ArtifactID, snap.Version, p)
	if err != nil {
		return nil
	}
	return f
}

// ResolvePath maps a URL path onto one version snap of artifact a. End-to-end
// encrypted versions have no paths the server knows: only E2EObject
// reaches their objects. A directory without an index page is listed only
// while a's file names are open (BrowseOpen); otherwise it is not found,
// like any other path no link leads to.
func (s *Files) ResolvePath(ctx context.Context, a *store.Artifact, snap Snapshot, urlPath string) Target {
	if !KindOf(a).ServesPaths() || snap.E2E || snap.Kind == domain.KindReview {
		// A review's two members are typed downloads (ReviewMember), never
		// paths of a site; a tunnel's app answers its own paths.
		return Target{}
	}
	switch snap.Kind {
	case domain.KindHTML:
		if urlPath == "/" || urlPath == "/index.html" {
			if f := s.fileAt(ctx, snap, "index.html"); f != nil {
				return Target{Kind: TargetFile, File: f}
			}
		}
		return Target{}
	case domain.KindFile:
		f := s.fileAt(ctx, snap, snap.Entry)
		switch {
		case f == nil:
			return Target{}
		case urlPath == "/":
			return Target{Kind: TargetViewer, File: f}
		case strings.TrimPrefix(urlPath, "/") == snap.Entry:
			return Target{Kind: TargetFile, File: f}
		}
		return Target{}
	}
	// Bundles.
	p := strings.TrimPrefix(path.Clean(urlPath), "/")
	trailing := strings.HasSuffix(urlPath, "/")
	if p == "" || p == "." {
		if f, _ := s.rootEntry(ctx, snap); f != nil {
			return Target{Kind: TargetFile, File: f}
		}
		return Target{Kind: TargetListing}
	}
	if f := s.fileAt(ctx, snap, p); f != nil {
		return Target{Kind: TargetFile, File: f}
	}
	if f := s.fileAt(ctx, snap, p+"/index.html"); f != nil {
		if !trailing {
			return Target{Kind: TargetRedirect, Location: "/" + p + "/"}
		}
		return Target{Kind: TargetFile, File: f}
	}
	if ok, _ := s.db.Artifacts().HasDir(ctx, snap.ArtifactID, snap.Version, p+"/"); ok && s.BrowseOpen(ctx, a, snap) {
		if !trailing {
			return Target{Kind: TargetRedirect, Location: "/" + p + "/"}
		}
		return Target{Kind: TargetListing, Dir: p + "/"}
	}
	if snap.SPA && snap.Entry != "" && path.Ext(p) == "" {
		if f := s.fileAt(ctx, snap, snap.Entry); f != nil {
			return Target{Kind: TargetFile, File: f}
		}
	}
	return Target{}
}

// rootEntry is the entry page a bundle's root serves, or nil when its root
// is a directory listing: no entry, or an entry file that is not stored.
func (s *Files) rootEntry(ctx context.Context, snap Snapshot) (*store.File, error) {
	if snap.Entry == "" {
		return nil, nil
	}
	f, err := s.db.Artifacts().FileAt(ctx, snap.ArtifactID, snap.Version, snap.Entry)
	if errors.Is(err, store.ErrNotFound) {
		return nil, nil
	}
	return f, err
}

// BrowseOpen reports whether viewers may see snap's file names in the code
// browser (DESIGN.md "Code browser"). The names of a single-file artifact,
// or of a bundle whose root is already a directory listing, are not secret,
// so those are always open. A bundle with an entry page keeps its unlinked
// files undiscoverable unless the owner turned on browse_files. Encrypted
// snapshots and tunnels have no names the server can show. A storage error
// answers closed.
func (s *Files) BrowseOpen(ctx context.Context, a *store.Artifact, snap Snapshot) bool {
	switch {
	case !KindOf(a).ServesPaths() || snap.E2E || snap.Kind == domain.KindReview:
		return false
	case a.BrowseFiles || snap.Kind != domain.KindBundle:
		return true
	}
	entry, err := s.rootEntry(ctx, snap)
	return err == nil && entry == nil
}

// OpenBlob opens stored content for streaming.
func (s *Files) OpenBlob(f *store.File) (*os.File, error) {
	fh, err := s.blobs.Open(f.Blob)
	if err != nil {
		s.log.Error("stored content missing", "blob", f.Blob)
		return nil, apperr.Internal(err)
	}
	return fh, nil
}

// DirEntry is one row of a directory listing.
type DirEntry struct {
	Name  string
	IsDir bool
	Size  int64
}

// listingEntries is the most entries an artifact's own directory listing
// shows; the code browser pages through any number.
const listingEntries = 5000

// ListDir returns the immediate children of dir in snap, directories first,
// for the artifact's own directory listing, and whether there are more than
// it returns (listingEntries). The code browser pages with ListDirPage.
func (s *Files) ListDir(ctx context.Context, snap Snapshot, dir string) (entries []DirEntry, more bool) {
	rows, _ := s.db.Artifacts().DirectoryPage(ctx, snap.ArtifactID, snap.Version, dir, nil, listingEntries+1)
	if len(rows) > listingEntries {
		rows, more = rows[:listingEntries], true
	}
	entries = make([]DirEntry, 0, len(rows))
	for _, r := range rows {
		entries = append(entries, DirEntry{Name: r.Name, IsDir: r.IsDir, Size: r.Size})
	}
	return entries, more
}
