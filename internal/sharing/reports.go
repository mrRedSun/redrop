package sharing

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/internal/domain"
	"github.com/mrRedSun/redrop/internal/ids"
	"github.com/mrRedSun/redrop/internal/notify"
	"github.com/mrRedSun/redrop/internal/security"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/pkg/api"
)

// Abuse reports (DESIGN.md "Abuse handling"): anyone may report a link
// through the form on the app origin; administrators work through the queue
// on the Moderation port. A report never acts on its own.

// reportCategories lists the categories a visitor may choose.
var reportCategories = []domain.ReportCategory{domain.CategoryPhishing, domain.CategoryMalware, domain.CategoryIllegal, domain.CategorySpam, domain.CategoryOther}

// Report limits, in Unicode code points except the URL (bytes).
const (
	maxReportURL     = 2048
	maxReportDetails = 2000
	maxReportContact = 200
	maxReportList    = 50 // one page of the admin queue
)

// ReportInput is a report as a visitor files it. Every field is untrusted.
type ReportInput struct {
	URL      string
	Category domain.ReportCategory
	Details  string
	Contact  string
}

// ReportAnnouncer is the mail side of new-report announcements: the
// batched report alerts (DESIGN.md "Email"). It gets the report ID only.
type ReportAnnouncer interface {
	Notify(reportID string)
}

// reportDesk is the intake side of abuse reports: the per-network rate
// limit, the key that hashes a reporter's network, and the channels that
// announce new reports (WithReportNotifier, WithReportAlerts).
type reportDesk struct {
	limiter  *security.Limiter // reports per client network
	key      []byte            // keys the hash of a reporter's network
	notifier notify.Notifier   // the webhook; notify.Discard without one
	alerts   ReportAnnouncer   // batched report-alert emails; nil = none
}

func newReportDesk(lim *security.Limiters, perHour int, key []byte) *reportDesk {
	return &reportDesk{
		limiter:  lim.New(perHour, time.Hour, maxLimiterKeys, security.EvictOldest),
		key:      key,
		notifier: notify.Discard{},
	}
}

// admit charges one report from network.
func (d *reportDesk) admit(network string) error {
	if !d.limiter.Allow(network) {
		return apperr.RateLimited("Too many reports from your network. Try again later.").WithRetryAfter(d.limiter.Wait(network))
	}
	return nil
}

// SubmitReport files a visitor's report from the client network. Rate
// limits, validation and the global cap answer the same whatever the URL
// names; past them the answer is always success, whether the report was
// stored or dropped (an unknown link, a full artifact, or a duplicate from
// the same network), so the form can't be used to find links.
func (s *Reports) SubmitReport(ctx context.Context, network string, in ReportInput) error {
	if err := s.reports.admit(network); err != nil {
		return err
	}
	slug, link, err := s.reportedLink(in.URL)
	if err != nil {
		return err
	}
	if !slices.Contains(reportCategories, in.Category) {
		return apperr.Invalid("Choose a category.")
	}
	details := strings.TrimSpace(cleanText(in.Details, true))
	if utf8.RuneCountInString(details) > maxReportDetails {
		return apperr.Invalid("Describe the problem in up to %d characters.", maxReportDetails)
	}
	contact := strings.TrimSpace(cleanText(in.Contact, false))
	if utf8.RuneCountInString(contact) > maxReportContact {
		return apperr.Invalid("The contact can have up to %d characters.", maxReportContact)
	}
	if n, err := s.db.Reports().CountOpenReports(ctx, domain.ReportVisitor); err != nil {
		return apperr.Internal(err)
	} else if n >= s.cfg.Abuse.ReportsMaxOpen {
		return s.queueFull()
	}
	a, err := s.lookup(ctx, slug)
	if err != nil {
		if !apperr.Is(err, apperr.KindNotFound) {
			return err // the database failed, whatever the link
		}
		return nil // unknown link: dropped, answered like a stored report
	}
	// Only artifacts the content host would serve can be reported: a revoked,
	// expired or exhausted link is already unavailable to visitors, and
	// storing (or refusing) a report for one would turn the form into an
	// oracle for which hidden links still exist.
	if a.Status(time.Now()) != domain.StatusActive {
		return nil
	}
	r := &store.Report{ArtifactID: a.ID, OwnerID: a.UserID, URL: link, Category: in.Category, Details: details, Contact: contact, Network: s.reports.networkKey(network)}
	stored, err := s.db.Reports().AddVisitorReport(ctx, r, s.cfg.Abuse.ReportsMaxOpen, s.cfg.Abuse.ReportsMaxOpenPerArtifact)
	if err != nil {
		return apperr.Internal(err)
	}
	if stored {
		s.log.Info("abuse report", "report", r.ID, "id", a.ID, "category", r.Category)
		s.reports.announce(r, a.OwnerUsername)
	}
	return nil
}

func (s *Reports) queueFull() error {
	msg := "This server isn't accepting reports right now."
	if c, ok := strings.CutPrefix(s.cfg.Abuse.Contact, "mailto:"); ok {
		msg += " Write to " + c + " instead."
	} else if s.cfg.Abuse.Contact != "" {
		msg += " Use " + s.cfg.Abuse.Contact + " instead."
	}
	return apperr.RateLimited("%s", msg)
}

// reportedLink checks content-host and configured app-origin intake URLs by
// syntax only. Content URLs keep their path and query, without a fragment;
// intake URLs become canonical content URLs, without a query or fragment.
func (s *Reports) reportedLink(raw string) (slug, link string, err error) {
	bad := apperr.Invalid("Enter the address of a page shared from this server, like %s.", s.cfg.ArtifactURL("amber-otter-quilt-river"))
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > maxReportURL {
		return "", "", bad
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.Opaque != "" {
		return "", "", bad
	}
	if s.cfg.PublicURL != nil && u.Scheme == s.cfg.PublicURL.Scheme && strings.EqualFold(u.Host, s.cfg.PublicURL.Host) {
		path, ok := strings.CutPrefix(u.EscapedPath(), api.E2EIntakePrefix)
		slug := strings.TrimSuffix(path, "/")
		if !ok || !ids.ValidSlug(slug) {
			return "", "", bad
		}
		return slug, s.cfg.ArtifactURL(slug), nil
	}
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	label, ok := strings.CutSuffix(host, "."+s.cfg.ContentHost())
	if !ok || !ids.ValidSlug(label) {
		return "", "", bad
	}
	u.Fragment, u.RawFragment = "", ""
	port := u.Port()
	u.Host = host
	if port != "" {
		u.Host = net.JoinHostPort(host, port)
	}
	return label, u.String(), nil
}

// networkKey is the keyed hash of a client network that a report keeps
// while it is open, for the duplicate check. The address itself is never
// stored.
func (d *reportDesk) networkKey(network string) string {
	m := hmac.New(sha256.New, d.key)
	m.Write([]byte(network))
	return hex.EncodeToString(m.Sum(nil))
}

// announce sends the webhook notification of a stored report: category,
// artifact ID and owner only. Report text, contacts, links and file names
// are untrusted and never leave the server this way.
func (d *reportDesk) announce(r *store.Report, owner string) {
	title := "redrop: abuse report"
	if r.Source == domain.ReportSystem {
		title = "redrop: upload flagged"
	}
	d.notifier.Notify(notify.Message{
		Level:   "warning",
		Title:   title,
		Message: fmt.Sprintf("Category %s, artifact %s, owner %s.", r.Category, r.ArtifactID, owner),
		Key:     "redrop-report-" + r.ID,
	})
	if d.alerts != nil {
		d.alerts.Notify(r.ID)
	}
}

// --- the admin queue ---

// AdminReport is a report as the queue shows it. Like AdminArtifact it
// carries no link to the artifact, with one exception: ReportedURL, the
// link a visitor submitted with the report (DESIGN.md "Admin queue").
type AdminReport struct {
	ID          string
	Source      domain.ReportSource
	Category    domain.ReportCategory
	Details     string // untrusted: the reporter's text, or the finding
	Contact     string // untrusted, unverified
	ReportedURL string // visitor reports: the normalized, fragment-free link; "" for system reports
	Version     int    // system reports: the flagged version
	Status      domain.ReportStatus
	CreatedAt   time.Time
	ClosedAt    *time.Time
	ClosedBy    string

	ArtifactID     string
	Artifact       *AdminArtifact // nil once the artifact is deleted
	OwnerUsername  string
	OwnerSuspended bool // the owner's account is disabled
	History        []AuditEntry
}

// AuditEntry is one action on a report.
type AuditEntry struct {
	At     time.Time
	Actor  string
	Action string
	Detail string
}

// ReportListPage is one page of the admin queue.
type ReportListPage struct {
	Reports  []AdminReport
	Total    int // for the active status and source filter
	Page     int // 1-based
	PageSize int
}

// Reports lists one page of the queue: status is open (the default),
// resolved, dismissed or all; source is visitor, system or all (the
// default). With both sources shown, visitor reports come first, then
// newest first within each source, so a flood of upload flags cannot bury
// a visitor's report. page is 1-based; out-of-range pages are empty.
func (m *Moderation) Reports(ctx context.Context, status, source string, page int) (ReportListPage, error) {
	byStatus, bySource := domain.ReportStatus(status), domain.ReportSource(source)
	switch byStatus {
	case "":
		byStatus = domain.ReportOpen
	case "all":
		byStatus = ""
	case domain.ReportOpen, domain.ReportResolved, domain.ReportDismissed:
	default:
		return ReportListPage{}, apperr.Invalid("status must be open, resolved, dismissed or all")
	}
	switch bySource {
	case "", "all":
		bySource = ""
	case domain.ReportVisitor, domain.ReportSystem:
	default:
		return ReportListPage{}, apperr.Invalid("source must be visitor, system or all")
	}
	if page < 1 {
		page = 1
	}
	rows, total, err := m.db.Reports().ListReports(ctx, byStatus, bySource, maxReportList, (page-1)*maxReportList)
	if err != nil {
		return ReportListPage{}, apperr.Internal(err)
	}
	views, err := m.reportViews(ctx, rows)
	if err != nil {
		return ReportListPage{}, err
	}
	return ReportListPage{Reports: views, Total: total, Page: page, PageSize: maxReportList}, nil
}

func (m *Moderation) reportViews(ctx context.Context, rows []store.Report) ([]AdminReport, error) {
	artifactIDs := make([]string, 0, len(rows))
	for _, r := range rows {
		artifactIDs = append(artifactIDs, r.ArtifactID)
	}
	slices.Sort(artifactIDs)
	arts, err := m.db.Reports().ArtifactsByIDs(ctx, slices.Compact(artifactIDs))
	if err != nil {
		return nil, apperr.Internal(err)
	}
	hist, err := m.db.Reports().AuditFor(ctx, rows)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	out := make([]AdminReport, 0, len(rows))
	for _, r := range rows {
		v := AdminReport{ID: r.ID, Source: r.Source, Category: r.Category, Details: r.Details, Contact: r.Contact, ReportedURL: r.URL,
			Version: r.Version, Status: r.Status, CreatedAt: r.CreatedAt, ClosedAt: r.ClosedAt, ClosedBy: r.ClosedBy,
			ArtifactID: r.ArtifactID, OwnerUsername: r.OwnerUsername, OwnerSuspended: r.OwnerDisabled, History: []AuditEntry{}}
		if a, ok := arts[r.ArtifactID]; ok {
			av := m.adminView(a)
			v.Artifact = &av
		}
		for _, e := range hist[r.ID] {
			v.History = append(v.History, AuditEntry{At: e.At, Actor: e.Actor, Action: e.Action, Detail: e.Detail})
		}
		out = append(out, v)
	}
	return out, nil
}

func (m *Moderation) report(ctx context.Context, id string) (AdminReport, error) {
	r, err := m.db.Reports().ReportByID(ctx, id)
	if err != nil {
		return AdminReport{}, reportErr(err)
	}
	views, err := m.reportViews(ctx, []store.Report{*r})
	if err != nil {
		return AdminReport{}, err
	}
	return views[0], nil
}

// SetReportStatus resolves, dismisses or reopens a report.
func (m *Moderation) SetReportStatus(ctx context.Context, admin, id string, status domain.ReportStatus) (AdminReport, error) {
	if status != domain.ReportOpen && status != domain.ReportResolved && status != domain.ReportDismissed {
		return AdminReport{}, apperr.Invalid("status must be open, resolved or dismissed")
	}
	if err := m.db.Reports().SetReportStatus(ctx, id, status, admin); err != nil {
		return AdminReport{}, reportErr(err)
	}
	m.log.Info("admin changed report", "admin", admin, "report", id, "status", status)
	return m.report(ctx, id)
}

// RevokeReported revokes the reported artifact as an administrator (the
// owner can't undo it) and resolves its open reports.
func (m *Moderation) RevokeReported(ctx context.Context, admin, id string) (AdminReport, error) {
	r, err := m.db.Reports().ReportByID(ctx, id)
	if err != nil {
		return AdminReport{}, reportErr(err)
	}
	detail, err := m.db.Reports().RevokeReported(ctx, id, admin)
	if err != nil {
		return AdminReport{}, reportErr(err)
	}
	// The queue revokes straight in the store, so the registry hears about
	// it here rather than through syncTunnel.
	m.syncTunnel(ctx, r.ArtifactID)
	m.log.Info("admin revoked reported artifact", "admin", admin, "report", id, "detail", detail)
	return m.report(ctx, id)
}

// SuspendReportedOwner suspends the reported artifact's owner: the account
// is disabled (no sign-in, no API tokens, so no publishing), every artifact
// it owns is revoked as an administrator, and their open reports are
// resolved. Administrator accounts are refused.
func (m *Moderation) SuspendReportedOwner(ctx context.Context, admin, id string) (AdminReport, error) {
	detail, err := m.db.Reports().SuspendReported(ctx, id, admin)
	if err != nil {
		return AdminReport{}, reportErr(err)
	}
	// The suspension disables the owner directly in the store, so their
	// tunnels are ended here rather than through the accounts service.
	if r, err := m.db.Reports().ReportByID(ctx, id); err == nil {
		m.tunnels.reg.EndUser(r.OwnerID)
	}
	m.log.Info("admin suspended reported owner", "admin", admin, "report", id, "detail", detail)
	return m.report(ctx, id)
}

func reportErr(err error) error {
	switch {
	case errors.Is(err, store.ErrNotFound):
		return apperr.NotFound("report not found")
	case errors.Is(err, store.ErrArtifactGone):
		return apperr.Conflict("the reported artifact was deleted")
	case errors.Is(err, store.ErrOwnerIsAdmin):
		return apperr.Conflict("the owner is an administrator; change their role on the Users page before suspending them")
	}
	return apperr.Internal(err)
}
