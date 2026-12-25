// Package app wires configuration, storage, services, and transports, and
// dispatches requests by Host between the app origin and the content domain.
package app

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/mrRedSun/redrop/internal/accounts"
	"github.com/mrRedSun/redrop/internal/blob"
	"github.com/mrRedSun/redrop/internal/brand"
	"github.com/mrRedSun/redrop/internal/config"
	"github.com/mrRedSun/redrop/internal/content"
	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/dashpaths"
	"github.com/mrRedSun/redrop/internal/hostclass"
	"github.com/mrRedSun/redrop/internal/httpapi"
	"github.com/mrRedSun/redrop/internal/janitor"
	"github.com/mrRedSun/redrop/internal/mail"
	"github.com/mrRedSun/redrop/internal/netutil"
	"github.com/mrRedSun/redrop/internal/notify"
	"github.com/mrRedSun/redrop/internal/readiness"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/internal/tunnel"
	"github.com/mrRedSun/redrop/internal/web"
	"github.com/mrRedSun/redrop/internal/webcontract"
	apitypes "github.com/mrRedSun/redrop/pkg/api"
)

// readyLimit bounds one round of /readyz checks: a database or data
// directory slower than this counts as unavailable.
const readyLimit = 2 * time.Second

// Options are runtime inputs that do not come from REDROP_* configuration.
type Options struct {
	Dashboard   fs.FS  // built SPA (index.html at root); nil disables it
	ShareAssets fs.FS  // share build with manifest.json; nil uses the embedded build
	CLIDir      string // prebuilt CLI binaries for /install.sh
	Offline     bool   // CLI administration and OpenAPI must not start mail delivery
}

type App struct {
	cfg      *config.Config
	log      *slog.Logger
	db       *store.Store
	Accounts *accounts.Service
	Sharing  *sharing.Service
	API      *httpapi.API
	Tunnels  *tunnel.Registry
	janitor  *janitor.Janitor
	mail     *mail.Queue // nil without REDROP_SMTP_ADDR
	handler  http.Handler
	// closers release what New built, in creation order; Close runs them
	// in reverse.
	closers closers
}

// closers is a stack of release functions. New pushes one per resource as
// it builds it, so a failure part-way releases exactly what was built.
type closers []func() error

func (c *closers) push(f func() error) { *c = append(*c, f) }

// pushFunc pushes a release function that cannot fail.
func (c *closers) pushFunc(f func()) { c.push(func() error { f(); return nil }) }

// close runs every release function, newest first, and returns the first
// error.
func (c closers) close() error {
	var first error
	for i := len(c) - 1; i >= 0; i-- {
		if err := c[i](); err != nil && first == nil {
			first = err
		}
	}
	return first
}

// shareAssets loads the share build pages need. Offline administration and
// OpenAPI generation serve no pages and may run before npm run build, so
// they go without one unless a test supplies it.
func shareAssets(opts Options) (*ui.Assets, error) {
	switch {
	case opts.ShareAssets != nil:
		return ui.Load(opts.ShareAssets)
	case opts.Offline:
		return nil, nil
	default:
		return ui.Embedded()
	}
}

// New opens storage and builds every component. Each component gets its
// collaborators at construction, so nothing is wired afterwards. If a step
// fails, everything built before it is released.
func New(cfg *config.Config, log *slog.Logger, opts Options) (_ *App, err error) {
	// Validate the share build before opening storage or starting workers.
	assets, err := shareAssets(opts)
	if err != nil {
		return nil, err
	}
	intake, err := content.NewIntake(cfg, assets)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(cfg.DataDir, 0o700); err != nil {
		return nil, err
	}
	secret, err := loadSecret(cfg)
	if err != nil {
		return nil, err
	}

	var cl closers
	defer func() {
		if err != nil {
			cl.close()
		}
	}()
	db, err := store.Open(filepath.Join(cfg.DataDir, "redrop.db"))
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}
	cl.push(db.Close)
	blobs, err := blob.New(cfg.DataDir)
	if err != nil {
		return nil, err
	}
	// Live tunnel connections: the sharing service reports access changes
	// to them, accounts report disabled users and deleted tokens.
	tunnels := tunnel.New(cfg.Tunnels, log)
	cl.pushFunc(tunnels.Close)

	shOpts := []sharing.Option{sharing.WithTunnels(tunnels)}
	if cfg.Abuse.NotifyURL != "" {
		webhook := notify.New(cfg.Abuse.NotifyURL, cfg.Abuse.NotifyToken, log)
		cl.pushFunc(webhook.Close)
		shOpts = append(shOpts, sharing.WithReportNotifier(webhook))
	}
	mailQueue, err := newMailQueue(cfg, db, log, opts.Offline)
	if err != nil {
		return nil, err
	}
	if mailQueue != nil {
		cl.pushFunc(mailQueue.Close)
		if len(cfg.Mail.NotifyEmail) > 0 {
			shOpts = append(shOpts, sharing.WithReportAlerts(mailQueue))
		}
	}
	sh, err := sharing.New(db, blobs, cfg, secret, log, shOpts...)
	if err != nil {
		return nil, err
	}
	cl.pushFunc(sh.Close)
	acc := accounts.New(db, cfg, secret, log, accounts.WithMailer(mailQueue), accounts.WithRevocations(tunnels))
	cl.pushFunc(acc.Close)

	clients := &netutil.ClientResolver{TrustedProxies: cfg.Clients.TrustedProxies, IPHeader: cfg.Clients.IPHeader, CountryHeader: cfg.Clients.CountryHeader, TrustedHops: cfg.Clients.TrustedHops}
	site := web.New(opts.Dashboard, opts.CLIDir, cfg.PublicOrigin())
	ready := readiness.New(readyLimit,
		readiness.Check{Name: "database", Run: db.Ping},
		readiness.Check{Name: "data_dir", Run: readiness.Writable(cfg.DataDir)},
	)
	api := httpapi.New(acc, sh, tunnels, ready, cfg, clients, log)
	installers := site.Installers()
	api.Mount("/install.sh", installers.ServeHTTP)
	api.Mount("/install.ps1", installers.ServeHTTP)
	api.Mount("/download/{file}", installers.ServeHTTP)
	api.Mount("/robots.txt", content.RobotsTxt)
	api.Mount(apitypes.E2EIntakePrefix+"{slug}", intake.Page)
	api.Mount(apitypes.E2EIntakePrefix+"{slug}/{$}", intake.Page)
	api.Mount(webcontract.E2EIntakeScriptPath, intake.Script)
	api.Mount(webcontract.E2EIntakeStylePath, intake.Style)
	api.Mount(content.SecurityTxtPath, content.SecurityTxt(cfg, cfg.PublicOrigin()))
	for _, p := range brand.Paths {
		api.Mount(p, brand.Handler)
	}
	api.Mount("/", site.SPA)

	hosts := hostclass.New(cfg.ContentHost())
	contentH := logContentFailures(hosts, log, content.New(sh, tunnels, cfg, clients, log, installers, assets))
	return &App{
		cfg: cfg, log: log, db: db, Accounts: acc, Sharing: sh, API: api, Tunnels: tunnels,
		janitor: janitor.New(sh.Maintenance(), db, cfg.DataDir, log), mail: mailQueue,
		handler: hostRouter(hosts, contentH, api.Handler()),
		closers: cl,
	}, nil
}

// newMailQueue builds the outbound mail queue (DESIGN.md "Email"): one
// queue, one worker, persisted send state. Report alerts batch on top of it;
// the webhook stays the instant channel. It is nil when mail is off, and its
// worker starts only in the serving process.
func newMailQueue(cfg *config.Config, db *store.Store, log *slog.Logger, offline bool) (*mail.Queue, error) {
	if !cfg.Mail.Enabled() {
		return nil, nil
	}
	m := cfg.Mail
	sm, err := mail.NewSMTP(mail.SMTPConfig{
		Addr: m.SMTPAddr, TLS: mail.TLSMode(m.SMTPTLS), Username: m.SMTPUsername, Password: m.SMTPPassword,
		CAFile: m.SMTPCAFile, From: m.From, InsecurePlain: m.InsecurePlain,
	})
	if err != nil {
		return nil, err
	}
	qc := mail.DefaultQueueConfig()
	// The accounts package owns the invite path; the worker mints the token.
	qc.InviteLink = func(secret string) string { return accounts.InviteURL(cfg, secret) }
	qc.Alerts = mail.AlertConfig{Addresses: m.NotifyEmail, Interval: m.AlertInterval, QueueURL: cfg.PublicOrigin() + dashpaths.AdminReports}
	q, err := mail.NewQueue(db, sm, m.From, log, qc)
	if err != nil {
		return nil, err
	}
	if !offline {
		if err := q.Start(); err != nil {
			q.Close()
			return nil, err
		}
	}
	return q, nil
}

// Close releases what New built: the tunnel connections first, then the
// services' background goroutines, the notification and mail workers, and
// last the database. Call it after Run has returned.
func (a *App) Close() error {
	a.Tunnels.Shutdown(tunnelShutdownWait)
	return a.closers.close()
}

// tunnelShutdownWait bounds how long shutdown waits for tunnel connections
// to close after telling their CLIs to reconnect elsewhere.
const tunnelShutdownWait = 5 * time.Second

// Handler routes content-domain hosts to the content transport and every
// other host to the API/dashboard.
func (a *App) Handler() http.Handler { return a.handler }

// hostRouter sends every host under the content domain (the apex, artifact
// hosts and invalid ones, which get the uniform miss) to the content
// transport, and every other host to the API and dashboard.
func hostRouter(hosts hostclass.Classifier, contentH, appH http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if hosts.Classify(r.Host).Content() {
			contentH.ServeHTTP(w, r)
			return
		}
		appH.ServeHTTP(w, r)
	})
}

// Run serves HTTP and background jobs until ctx is cancelled.
func (a *App) Run(ctx context.Context) error {
	if url, err := a.Accounts.Bootstrap(ctx); err != nil {
		return err
	} else if url != "" {
		a.log.Warn("no users exist yet; open this one-time link to create the admin account (valid 24h)", "url", url)
	}
	for _, w := range a.cfg.Warnings() {
		a.log.Warn("insecure configuration", "warning", w)
	}
	go a.Accounts.WarmUp(ctx)
	go a.janitor.Run(ctx)
	srv := &http.Server{
		Addr:              a.cfg.Listen,
		Handler:           a.handler,
		ReadHeaderTimeout: 15 * time.Second,
		IdleTimeout:       2 * time.Minute,
		MaxHeaderBytes:    64 << 10,
		// No read/write timeouts: uploads and downloads can be large and slow.
	}
	// Live reload streams never end on their own: end them when shutdown
	// starts, or Shutdown would wait for them until its timeout.
	srv.RegisterOnShutdown(a.Sharing.Live().EndLiveStreams)
	srv.RegisterOnShutdown(a.Sharing.Reviews().EndReviewWaits)
	errc := make(chan error, 1)
	go func() { errc <- srv.ListenAndServe() }()
	a.log.Info("redrop listening", "addr", a.cfg.Listen, "public_url", a.cfg.PublicOrigin(), "content_url", a.cfg.ContentURL.String(), "version", httpapi.Version)
	select {
	case err := <-errc:
		return err
	case <-ctx.Done():
		sctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		// In-flight requests finish first, tunnelled ones included; the
		// tunnel connections are hijacked, so Shutdown doesn't wait for
		// them: they are told to reconnect (1001) once it returns.
		err := srv.Shutdown(sctx)
		a.Tunnels.Shutdown(tunnelShutdownWait)
		return err
	}
}

// loadSecret reads the signing secret, generating one on first start.
func loadSecret(cfg *config.Config) ([]byte, error) {
	path := cfg.SecretFile
	if path == "" {
		path = filepath.Join(cfg.DataDir, "secret.key")
	}
	b, err := os.ReadFile(path)
	switch {
	case err == nil:
		s := strings.TrimSpace(string(b))
		if len(s) < 32 {
			return nil, fmt.Errorf("%s: secret must be at least 32 characters", path)
		}
		return []byte(s), nil
	case !errors.Is(err, fs.ErrNotExist) || cfg.SecretFile != "":
		return nil, err
	}
	raw := make([]byte, 48)
	if _, err := rand.Read(raw); err != nil {
		return nil, err
	}
	s := hex.EncodeToString(raw)
	if err := os.WriteFile(path, []byte(s+"\n"), 0o600); err != nil {
		return nil, err
	}
	return []byte(s), nil
}
