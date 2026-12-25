// Package sharing implements uploads, publishing, artifact lifecycle,
// versions, and the access rules for shared links. It is transport-agnostic.
package sharing

import (
	"crypto/hmac"
	"crypto/sha256"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"time"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/internal/blob"
	"github.com/mrRedSun/redrop/internal/config"
	"github.com/mrRedSun/redrop/internal/notify"
	"github.com/mrRedSun/redrop/internal/security"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/pkg/api"
)

// Actor is who performs an owner operation.
type Actor struct {
	UserID    string
	Username  string
	Quota     int64
	TokenID   string // set when acting through an API token
	TokenName string
	// TokenExpires is when that token stops working (nil = never); a tunnel
	// it connects ends then.
	TokenExpires *time.Time
}

// Service is the sharing domain: uploads, publication, artifact lifecycle
// and the access rules of shared links. Its public API is split into
// capability sub-services, each a narrow view of one shared core; a
// transport takes only the ones it uses:
//
//   - Artifacts: an owner's artifacts, versions and publication
//   - Uploads: resumable uploads and their background checks
//   - Access: the link's access decision, gates, views and viewer frame
//   - Files: stored files as viewers reach them, previews and listings
//   - Feedback: viewer comments
//   - Reviews: review rounds, for the reviewer and the owner
//   - Reports: abuse-report intake
//   - Tunnels: creating and connecting tunnels
//   - Live: live reload leases and streams
//   - Moderation: the administrators' metadata-only view
//   - Maintenance: retention sweeps and blob garbage collection
//
// Close stops every background goroutine the core's components own.
type Service struct{ *core }

// Artifacts returns the owner artifact operations.
func (s *Service) Artifacts() *Artifacts { return &Artifacts{core: s.core, pub: publisher{s.core}} }

// Uploads returns the upload operations.
func (s *Service) Uploads() *Uploads { return &Uploads{s.core} }

// Access returns the link access rules.
func (s *Service) Access() *Access { return &Access{s.core} }

// Files returns viewer file access and previews.
func (s *Service) Files() *Files { return &Files{s.core} }

// Feedback returns viewer comments.
func (s *Service) Feedback() *Feedback { return &Feedback{s.core} }

// Reviews returns review rounds.
func (s *Service) Reviews() *Reviews { return &Reviews{s.core} }

// Reports returns abuse-report intake.
func (s *Service) Reports() *Reports { return &Reports{s.core} }

// Tunnels returns tunnel creation and connection checks.
func (s *Service) Tunnels() *Tunnels { return &Tunnels{s.core} }

// Live returns live reload leases and streams.
func (s *Service) Live() *Live { return &Live{s.core} }

// Maintenance returns the janitor's sweeps.
func (s *Service) Maintenance() *Maintenance { return &Maintenance{s.core} }

// The capability sub-services. Each is a view of the one core and holds
// nothing else, so any number of them may exist.
type (
	Artifacts struct {
		*core
		pub publisher
	}
	Uploads     struct{ *core }
	Access      struct{ *core }
	Files       struct{ *core }
	Feedback    struct{ *core }
	Reviews     struct{ *core }
	Reports     struct{ *core }
	Tunnels     struct{ *core }
	Live        struct{ *core }
	Maintenance struct{ *core }
	// publisher is Artifacts' publication pipeline: the publication slot,
	// materializing an upload and checking a review's members.
	publisher struct{ *core }
)

// core is the state every sub-service shares and the helpers more than one
// of them uses. Self-contained subsystems hang off it as narrow components,
// each with its own state and lifecycle:
//
//   - sign: one HMAC signer per purpose (signers.go)
//   - unlock: password-gate rate limits (unlock.go)
//   - reports: abuse-report intake and announcements (reports.go)
//   - scans: the background upload-check queue (scan.go)
//   - live: live reload leases and streams (live.go)
//   - review: review-guide caches and owner long polls (review_state.go)
//   - tunnels: the link to live tunnel connections (tunnels.go)
//
// Close stops every background goroutine they own.
type core struct {
	db        *store.Store
	blobs     *blob.Store
	cfg       *config.Config
	log       *slog.Logger
	uploadDir string
	now       func() time.Time // review event times; tests replace it

	sign     signers
	limiters *security.Limiters // owns every rate limiter below; Close stops them
	unlock   unlockGate
	reports  *reportDesk
	scans    *scanQueue
	live     *liveHub
	review   *reviewState
	tunnels  *tunnelLink
	uploads  uploadClaims

	// publication serializes materialization, commit/rollback, and GC's
	// reference snapshot (not its sweep: see CollectGarbage). Waiting
	// requests do no decompression and can leave through their context.
	publication chan struct{}
	// afterBlobSnapshot runs between CollectGarbage's snapshot and its
	// sweep; tests use it to act while the sweep is pending. Nil otherwise.
	afterBlobSnapshot func()
}

// Option wires an optional collaborator at construction.
type Option func(*core)

// WithTunnels connects the service to the live tunnel connections, so
// changes to a tunnel reach its connection and listings show whether it is
// online. Without it, tunnels are always offline.
func WithTunnels(t TunnelRegistry) Option { return func(s *core) { s.tunnels.reg = t } }

// WithReportNotifier announces new reports through n (the webhook).
// Without it, nothing is sent.
func WithReportNotifier(n notify.Notifier) Option { return func(s *core) { s.reports.notifier = n } }

// WithReportAlerts wires the batched report-alert emails.
func WithReportAlerts(a ReportAnnouncer) Option { return func(s *core) { s.reports.alerts = a } }

// maxLimiterKeys bounds each unlock limiter's table (about 10 MiB when
// full). The per-network tables evict their oldest entry when full: the
// per-artifact budget bounds guessing on its own. The budget refuses
// instead: it is that bound, and only a client that knows a link creates
// its key.
const maxLimiterKeys = 50_000

func New(db *store.Store, blobs *blob.Store, cfg *config.Config, secret []byte, log *slog.Logger, opts ...Option) (*Service, error) {
	lim := security.NewLimiters(time.Now)
	s := &core{
		db: db, blobs: blobs, cfg: cfg, log: log,
		uploadDir:   filepath.Join(cfg.DataDir, "uploads"),
		now:         time.Now,
		sign:        newSigners(secret),
		limiters:    lim,
		unlock:      newUnlockGate(lim),
		reports:     newReportDesk(lim, cfg.Abuse.ReportsPerHour, derivedKey(secret, "report-network")),
		live:        newLiveHub(cfg.Live.MaxStreams, cfg.Live.MaxStreamsPerArtifact, time.Now),
		review:      newReviewState(cfg.Review),
		tunnels:     &tunnelLink{reg: noTunnels{}},
		publication: make(chan struct{}, 1),
	}
	for _, o := range opts {
		o(s)
	}
	if err := os.MkdirAll(s.uploadDir, 0o700); err != nil {
		(&Service{s}).Close()
		return nil, err
	}
	s.scans = startScanQueue(s.log, (&Uploads{s}).checkUpload)
	return &Service{s}, nil
}

// Close stops the background work of every component: the upload-check
// worker, live streams, review long polls, and the rate limiters' sweepers.
// The service stays usable; call it once requests have drained, at
// shutdown. It is safe to call more than once.
func (s *Service) Close() {
	if s.scans != nil {
		s.scans.close()
	}
	s.live.shutdown()
	s.review.waits.shutdown()
	s.limiters.Close()
}

// derivedKey is a key for one purpose, derived from the server secret.
func derivedKey(secret []byte, purpose string) []byte {
	m := hmac.New(sha256.New, secret)
	m.Write([]byte(purpose))
	return m.Sum(nil)
}

func mapStore(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, store.ErrNotFound):
		return apperr.NotFound("not found")
	case errors.Is(err, store.ErrUploadLimit):
		return apperr.TooLarge("too many open upload sessions; finish an upload or wait for expiry")
	case errors.Is(err, store.ErrQuota):
		return apperr.TooLarge("storage quota exceeded (your quota or the server total); delete or let old artifacts expire")
	case errors.Is(err, store.ErrIDTaken):
		return apperr.Conflict("the reserved artifact ID is already in use; publish again")
	case errors.Is(err, store.ErrVersionTaken):
		return apperr.Conflict("another version took this version number first; encrypt for the next number and publish again").WithCode(codeVersionConflict)
	case errors.Is(err, store.ErrReviewKind):
		return apperr.Conflict("an artifact's versions are all review guides or none").WithCode(api.CodeNotReview)
	case errors.Is(err, store.ErrReviewOpen):
		return apperr.Conflict("the current review round is still open: supersede it explicitly, or wait for the reviewer to finish").WithCode(api.CodeReviewOpen)
	case errors.Is(err, store.ErrReviewFinished):
		return apperr.Conflict("the reviewer finished the current round: read their review, then publish without supersede").WithCode(api.CodeReviewFinished)
	case errors.Is(err, store.ErrStaleVersion):
		return apperr.Conflict("the current version is not the one you expected; read the artifact again").WithCode(api.CodeStaleVersion)
	}
	return apperr.Internal(err)
}
