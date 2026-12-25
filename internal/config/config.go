// Package config loads redrop server configuration from the environment.
package config

import (
	"fmt"
	"net"
	"net/http"
	"net/mail"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"golang.org/x/net/publicsuffix"

	"github.com/mrRedSun/redrop/pkg/api"
)

type OIDCProvider struct {
	ID           string
	Label        string
	Issuer       string
	ClientID     string
	ClientSecret string
	Scopes       []string
}

// Config is the server configuration. Settings of one feature are grouped
// in their own struct, each loaded and validated by its own helper.
type Config struct {
	Listen     string
	DataDir    string
	PublicURL  *url.URL // dashboard/API origin
	ContentURL *url.URL // content base; artifacts live at <slug>.<host>
	SecretFile string

	// Insecure disables Secure cookies and the __Host- prefix (plain HTTP dev only).
	Insecure bool

	// InfoButtonDefault shows the info button (and, for HTML artifacts and
	// bundles, the viewer frame) on artifacts that have no explicit setting
	// of their own; file pages show the panel natively.
	InfoButtonDefault bool

	// APIDocs serves the interactive API docs page at /api/docs. It loads a
	// third-party script without a pinned version and without the
	// dashboard's CSP, so it is off unless REDROP_API_DOCS=true.
	// /api/openapi.json is always served.
	APIDocs bool

	// MarketingPage serves redrop's product landing page on the bare content
	// apex, open to search engines, instead of the neutral notice
	// (REDROP_MARKETING_PAGE). Artifact hosts stay unindexed either way. It
	// is off, so a self-hosted server never advertises redrop by default.
	MarketingPage bool

	// MarketingExamplesFile is the optional JSON file mapping /examples
	// catalog IDs to live never-expiring artifact URLs
	// (REDROP_MARKETING_EXAMPLES_FILE). Loaded only when MarketingPage is on.
	MarketingExamplesFile string
	MarketingExamples     map[string]MarketingExampleLink

	Expiry        Expiry    // link lifetimes and retention
	Storage       Storage   // sizes, quotas and upload limits
	Views         Views     // view-counting windows
	ContentMisses RateBurst // artifact-host misses per client network
	Feedback      Feedback  // viewer feedback
	Review        Review    // review guides
	Abuse         Abuse     // abuse reports and their notifications
	Live          Live      // live reload
	Clients       Clients   // client address and country resolution
	Auth          Auth      // sign-in methods
	Tunnels       Tunnels   // limits of `redrop tunnel` (tunnel.go)
	Mail          Mail      // outbound mail (mail.go)
}

// Expiry is how long links live and how long expired ones are kept.
type Expiry struct {
	DefaultTTL       time.Duration
	DefaultNever     bool
	MaxTTL           time.Duration // 0 = unlimited, never allowed
	AllowNever       bool
	ExpiredRetention time.Duration
}

// Storage bounds what users store and upload.
type Storage struct {
	MaxVersionBytes   int64
	MaxTotalBytes     int64
	DefaultQuotaBytes int64
	MaxFiles          int
	MaxOpenUploads    int // per user, including expired sessions awaiting cleanup
	ChunkSize         int64
	KeepVersions      int // 0 = unlimited
}

// Views are the windows a counted view stays open for one visitor:
// Limited on view-limited links, Password on password-protected ones.
type Views struct {
	WindowLimited  time.Duration
	WindowPassword time.Duration
}

// RateBurst is a token bucket per client network: a burst, then a steady
// refill per minute.
type RateBurst struct {
	Burst     int
	PerMinute int
}

// Feedback (DESIGN.md "Viewer feedback"): comments a client may post (a
// burst, then a refill per minute), and the most comments one artifact
// keeps.
type Feedback struct {
	RateBurst
	MaxPerArtifact int
}

// Review (DESIGN.md "Review guides"): reviewer requests a client network may
// make to the review endpoints (a burst, then a refill per minute), and the
// most owner long polls waiting at once: on the server, per user and per
// artifact.
type Review struct {
	RateBurst
	MaxWaits            int
	MaxWaitsPerUser     int
	MaxWaitsPerArtifact int
}

// Abuse handling (DESIGN.md "Abuse handling").
type Abuse struct {
	// Contact is the security.txt contact as a URI (mailto: or https:),
	// "" when unset.
	Contact string
	// ReportsPerHour is how many reports a client network may file;
	// ReportsMaxOpen and ReportsMaxOpenPerArtifact cap open visitor reports.
	ReportsPerHour            int
	ReportsMaxOpen            int
	ReportsMaxOpenPerArtifact int
	// NotifyURL receives a JSON POST for every new report ("" = off), with
	// NotifyToken as a bearer token when set. Neither is ever logged.
	NotifyURL   string
	NotifyToken string
}

// Live reload (DESIGN.md "Live reload"): how long a watch session's lease
// lasts, how often an open stream sends a keep-alive (under Cloudflare's
// idle cut), and how many streams may be open on the server and per
// artifact.
type Live struct {
	Lease                 time.Duration
	KeepAlive             time.Duration
	MaxStreams            int
	MaxStreamsPerArtifact int
}

// Clients is how a request's client address and country are read.
type Clients struct {
	TrustedProxies []*net.IPNet
	IPHeader       string // honoured only from trusted proxies
	// TrustedHops (REDROP_TRUSTED_HOPS) is how many proxies append to
	// X-Forwarded-For before redrop; 0 walks the header past trusted
	// addresses instead.
	TrustedHops   int
	CountryHeader string
}

// Auth is how users sign in.
type Auth struct {
	OIDC             []OIDCProvider
	PasswordLogin    bool
	AdminRequiresSSO bool
}

func env(key, def string) string {
	if v, ok := os.LookupEnv(key); ok && strings.TrimSpace(v) != "" {
		return strings.TrimSpace(v)
	}
	return def
}

func envBool(key string, def bool) (bool, error) {
	v := env(key, "")
	if v == "" {
		return def, nil
	}
	b, err := strconv.ParseBool(v)
	if err != nil {
		return false, fmt.Errorf("%s: %w", key, err)
	}
	return b, nil
}

// ParseBytes parses sizes such as 500MB, 50GB, 10GiB, 1048576.
func ParseBytes(s string) (int64, error) {
	s = strings.ToUpper(strings.TrimSpace(s))
	mult := int64(1)
	for _, u := range []struct {
		suf string
		m   int64
	}{
		{"TIB", 1 << 40}, {"GIB", 1 << 30}, {"MIB", 1 << 20}, {"KIB", 1 << 10},
		{"TB", 1e12}, {"GB", 1e9}, {"MB", 1e6}, {"KB", 1e3},
		{"T", 1 << 40}, {"G", 1 << 30}, {"M", 1 << 20}, {"K", 1 << 10}, {"B", 1},
	} {
		if strings.HasSuffix(s, u.suf) {
			mult = u.m
			s = strings.TrimSpace(strings.TrimSuffix(s, u.suf))
			break
		}
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil || f < 0 {
		return 0, fmt.Errorf("invalid size %q", s)
	}
	return int64(f * float64(mult)), nil
}

func envBytes(key, def string) (int64, error) {
	n, err := ParseBytes(env(key, def))
	if err != nil {
		return 0, fmt.Errorf("%s: %w", key, err)
	}
	return n, nil
}

func envPositiveInt(key, def string) (int, error) {
	n, err := strconv.Atoi(env(key, def))
	if err != nil || n < 1 {
		return 0, fmt.Errorf("%s must be a positive integer (got %q)", key, env(key, def))
	}
	return n, nil
}

func envDuration(key, def string) (time.Duration, bool, error) {
	d, never, err := api.ParseTTL(env(key, def))
	if err != nil {
		return 0, false, fmt.Errorf("%s: %w", key, err)
	}
	return d, never, nil
}

// envDurationIn parses a Go duration (such as 20s) between lo and hi.
func envDurationIn(key, def string, lo, hi time.Duration) (time.Duration, error) {
	d, err := time.ParseDuration(env(key, def))
	if err != nil || d < lo || d > hi {
		return 0, fmt.Errorf("%s must be a duration from %s to %s (got %q)", key, lo, hi, env(key, def))
	}
	return d, nil
}

func readSecret(direct, file string) (string, error) {
	if v := env(file, ""); v != "" {
		b, err := os.ReadFile(v)
		if err != nil {
			return "", fmt.Errorf("%s: %w", file, err)
		}
		return strings.TrimSpace(string(b)), nil
	}
	return env(direct, ""), nil
}

func parseOrigin(key, def string) (*url.URL, error) {
	raw := env(key, def)
	u, err := url.Parse(strings.TrimRight(raw, "/"))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || (u.Path != "" && u.Path != "/") {
		return nil, fmt.Errorf("%s must be an origin like https://example.com (got %q)", key, raw)
	}
	u.Path = ""
	u.Host = strings.ToLower(u.Host)
	return u, nil
}

// registrableDomain is the site a browser groups host into: its eTLD+1 by
// the Public Suffix List. An IP address, or a host that is itself a public
// suffix or a single label (such as localhost), is its own site.
func registrableDomain(host string) string {
	if net.ParseIP(host) != nil {
		return host
	}
	if d, err := publicsuffix.EffectiveTLDPlusOne(host); err == nil {
		return d
	}
	return host
}

// Load reads configuration from REDROP_* environment variables.
func Load() (*Config, error) {
	c := &Config{
		Listen:     env("REDROP_LISTEN", ":8080"),
		DataDir:    env("REDROP_DATA_DIR", "/data"),
		SecretFile: env("REDROP_SECRET_FILE", ""),
	}
	if err := c.loadOrigins(); err != nil {
		return nil, err
	}
	var err error
	if c.Expiry, err = loadExpiry(); err != nil {
		return nil, err
	}
	if c.Views, err = loadViews(); err != nil {
		return nil, err
	}
	if c.Storage, err = loadStorage(); err != nil {
		return nil, err
	}
	if c.InfoButtonDefault, err = envBool("REDROP_INFO_BUTTON_DEFAULT", true); err != nil {
		return nil, err
	}
	if c.ContentMisses, err = loadRateBurst("REDROP_CONTENT_MISS", "30", "5"); err != nil {
		return nil, err
	}
	if c.Feedback, err = loadFeedback(); err != nil {
		return nil, err
	}
	if c.Review, err = loadReview(); err != nil {
		return nil, err
	}
	if c.Live, err = loadLive(); err != nil {
		return nil, err
	}
	if c.Abuse, err = loadAbuse(); err != nil {
		return nil, err
	}
	if c.Clients, err = loadClients(); err != nil {
		return nil, err
	}
	if c.Auth, err = loadAuth(); err != nil {
		return nil, err
	}
	if c.APIDocs, err = envBool("REDROP_API_DOCS", false); err != nil {
		return nil, err
	}
	if c.MarketingPage, err = envBool("REDROP_MARKETING_PAGE", false); err != nil {
		return nil, err
	}
	c.MarketingExamplesFile = env("REDROP_MARKETING_EXAMPLES_FILE", "")
	if c.MarketingPage && c.MarketingExamplesFile != "" {
		if c.MarketingExamples, err = c.loadMarketingExamples(c.MarketingExamplesFile); err != nil {
			return nil, err
		}
	}
	if c.Tunnels, err = loadTunnels(); err != nil {
		return nil, err
	}
	if c.Mail, err = loadMail(); err != nil {
		return nil, err
	}
	return c, nil
}

// loadOrigins reads the app and content origins, which must be different
// sites, and the cookie mode that follows from the app origin.
func (c *Config) loadOrigins() error {
	var err error
	if c.PublicURL, err = parseOrigin("REDROP_PUBLIC_URL", "http://localhost:8080"); err != nil {
		return err
	}
	if c.ContentURL, err = parseOrigin("REDROP_CONTENT_URL", ""); err != nil {
		return err
	}
	if c.PublicURL.Hostname() == c.ContentURL.Hostname() || strings.HasSuffix(c.PublicURL.Hostname(), "."+c.ContentURL.Hostname()) {
		return fmt.Errorf("REDROP_PUBLIC_URL must not be the content domain or one of its subdomains")
	}
	if site := registrableDomain(c.PublicURL.Hostname()); site == registrableDomain(c.ContentURL.Hostname()) {
		return fmt.Errorf("REDROP_PUBLIC_URL and REDROP_CONTENT_URL must be on different registrable domains (both are under %s): "+
			"artifact pages would be same-site with the dashboard", site)
	}
	c.Insecure, err = envBool("REDROP_INSECURE_COOKIES", c.PublicURL.Scheme == "http")
	return err
}

func loadExpiry() (Expiry, error) {
	var e Expiry
	var err error
	if e.DefaultTTL, e.DefaultNever, err = envDuration("REDROP_DEFAULT_TTL", "7d"); err != nil {
		return e, err
	}
	var maxNever bool
	if e.MaxTTL, maxNever, err = envDuration("REDROP_MAX_TTL", "never"); err != nil {
		return e, err
	}
	if maxNever {
		e.MaxTTL = 0
	}
	if e.AllowNever, err = envBool("REDROP_ALLOW_NEVER", maxNever); err != nil {
		return e, err
	}
	if e.ExpiredRetention, _, err = envDuration("REDROP_EXPIRED_RETENTION", "72h"); err != nil {
		return e, err
	}
	return e, nil
}

func loadViews() (Views, error) {
	var v Views
	var err error
	if v.WindowLimited, _, err = envDuration("REDROP_VIEW_WINDOW_LIMITED", "1h"); err != nil {
		return v, err
	}
	if v.WindowPassword, _, err = envDuration("REDROP_VIEW_WINDOW_PASSWORD", "12h"); err != nil {
		return v, err
	}
	return v, nil
}

func loadStorage() (Storage, error) {
	var st Storage
	var err error
	if st.MaxVersionBytes, err = envBytes("REDROP_MAX_VERSION_SIZE", "500MB"); err != nil {
		return st, err
	}
	if st.MaxTotalBytes, err = envBytes("REDROP_MAX_TOTAL_SIZE", "50GB"); err != nil {
		return st, err
	}
	if st.DefaultQuotaBytes, err = envBytes("REDROP_DEFAULT_QUOTA", "10GB"); err != nil {
		return st, err
	}
	if st.ChunkSize, err = envBytes("REDROP_CHUNK_SIZE", "32MiB"); err != nil {
		return st, err
	}
	if st.MaxFiles, err = strconv.Atoi(env("REDROP_MAX_FILES", "20000")); err != nil {
		return st, fmt.Errorf("REDROP_MAX_FILES: %w", err)
	}
	if st.MaxOpenUploads, err = envPositiveInt("REDROP_MAX_OPEN_UPLOADS", "8"); err != nil {
		return st, err
	}
	if st.KeepVersions, err = strconv.Atoi(env("REDROP_KEEP_VERSIONS", "0")); err != nil {
		return st, fmt.Errorf("REDROP_KEEP_VERSIONS: %w", err)
	}
	return st, nil
}

// loadRateBurst reads <prefix>_BURST and <prefix>_PER_MINUTE.
func loadRateBurst(prefix, burst, perMinute string) (RateBurst, error) {
	var r RateBurst
	var err error
	if r.Burst, err = envPositiveInt(prefix+"_BURST", burst); err != nil {
		return r, err
	}
	if r.PerMinute, err = envPositiveInt(prefix+"_PER_MINUTE", perMinute); err != nil {
		return r, err
	}
	return r, nil
}

func loadFeedback() (Feedback, error) {
	var f Feedback
	var err error
	if f.RateBurst, err = loadRateBurst("REDROP_FEEDBACK", "5", "1"); err != nil {
		return f, err
	}
	if f.MaxPerArtifact, err = envPositiveInt("REDROP_FEEDBACK_MAX_PER_ARTIFACT", "500"); err != nil {
		return f, err
	}
	return f, nil
}

func loadReview() (Review, error) {
	var r Review
	var err error
	if r.RateBurst, err = loadRateBurst("REDROP_REVIEW", "10", "30"); err != nil {
		return r, err
	}
	if r.MaxWaits, err = envPositiveInt("REDROP_REVIEW_MAX_WAITS", "64"); err != nil {
		return r, err
	}
	if r.MaxWaitsPerUser, err = envPositiveInt("REDROP_REVIEW_MAX_WAITS_PER_USER", "4"); err != nil {
		return r, err
	}
	if r.MaxWaitsPerArtifact, err = envPositiveInt("REDROP_REVIEW_MAX_WAITS_PER_ARTIFACT", "4"); err != nil {
		return r, err
	}
	return r, nil
}

func loadLive() (Live, error) {
	var l Live
	var err error
	if l.Lease, err = envDurationIn("REDROP_LIVE_LEASE", "60s", 15*time.Second, 10*time.Minute); err != nil {
		return l, err
	}
	if l.KeepAlive, err = envDurationIn("REDROP_LIVE_KEEPALIVE", "20s", time.Second, 29*time.Second); err != nil {
		return l, err
	}
	if l.MaxStreams, err = envPositiveInt("REDROP_LIVE_MAX_STREAMS", "1000"); err != nil {
		return l, err
	}
	if l.MaxStreamsPerArtifact, err = envPositiveInt("REDROP_LIVE_MAX_STREAMS_PER_ARTIFACT", "100"); err != nil {
		return l, err
	}
	return l, nil
}

func loadAbuse() (Abuse, error) {
	var a Abuse
	var err error
	if a.Contact, err = parseAbuseContact(env("REDROP_ABUSE_CONTACT", "")); err != nil {
		return a, err
	}
	if a.ReportsPerHour, err = envPositiveInt("REDROP_REPORTS_PER_HOUR", "5"); err != nil {
		return a, err
	}
	if a.ReportsMaxOpen, err = envPositiveInt("REDROP_REPORTS_MAX_OPEN", "1000"); err != nil {
		return a, err
	}
	if a.ReportsMaxOpenPerArtifact, err = envPositiveInt("REDROP_REPORTS_MAX_OPEN_PER_ARTIFACT", "20"); err != nil {
		return a, err
	}
	if a.NotifyURL, err = parseNotifyURL(env("REDROP_NOTIFY_URL", "")); err != nil {
		return a, err
	}
	if f := env("REDROP_NOTIFY_TOKEN_FILE", ""); f != "" {
		if a.NotifyURL == "" {
			return a, fmt.Errorf("REDROP_NOTIFY_TOKEN_FILE needs REDROP_NOTIFY_URL")
		}
		if a.NotifyToken, err = readSecret("", "REDROP_NOTIFY_TOKEN_FILE"); err != nil {
			return a, err
		}
		if a.NotifyToken == "" || strings.ContainsAny(a.NotifyToken, "\r\n") {
			return a, fmt.Errorf("REDROP_NOTIFY_TOKEN_FILE must hold one non-empty line")
		}
	}
	return a, nil
}

func loadClients() (Clients, error) {
	var c Clients
	for _, cidr := range strings.FieldsFunc(env("REDROP_TRUSTED_PROXIES", "127.0.0.1/32,::1/128"), func(r rune) bool { return r == ',' || r == ' ' }) {
		if !strings.Contains(cidr, "/") {
			if strings.Contains(cidr, ":") {
				cidr += "/128"
			} else {
				cidr += "/32"
			}
		}
		_, n, perr := net.ParseCIDR(cidr)
		if perr != nil {
			return c, fmt.Errorf("REDROP_TRUSTED_PROXIES: %w", perr)
		}
		c.TrustedProxies = append(c.TrustedProxies, n)
	}
	c.IPHeader = env("REDROP_CLIENT_IP_HEADER", "X-Forwarded-For")
	var err error
	if c.TrustedHops, err = strconv.Atoi(env("REDROP_TRUSTED_HOPS", "0")); err != nil || c.TrustedHops < 0 || c.TrustedHops > maxTrustedHops {
		return c, fmt.Errorf("REDROP_TRUSTED_HOPS must be a whole number from 0 to %d (got %q)", maxTrustedHops, env("REDROP_TRUSTED_HOPS", "0"))
	}
	if c.TrustedHops > 0 && http.CanonicalHeaderKey(c.IPHeader) != "X-Forwarded-For" {
		return c, fmt.Errorf("REDROP_TRUSTED_HOPS counts X-Forwarded-For entries; it needs REDROP_CLIENT_IP_HEADER=X-Forwarded-For (got %q)", c.IPHeader)
	}
	c.CountryHeader = env("REDROP_COUNTRY_HEADER", "CF-IPCountry")
	return c, nil
}

func loadAuth() (Auth, error) {
	var a Auth
	var err error
	if a.PasswordLogin, err = envBool("REDROP_PASSWORD_LOGIN", true); err != nil {
		return a, err
	}
	for _, id := range strings.FieldsFunc(env("REDROP_OIDC_PROVIDERS", ""), func(r rune) bool { return r == ',' || r == ' ' }) {
		id = strings.ToLower(id)
		up := "REDROP_OIDC_" + strings.ToUpper(strings.ReplaceAll(id, "-", "_")) + "_"
		secret, serr := readSecret(up+"CLIENT_SECRET", up+"CLIENT_SECRET_FILE")
		if serr != nil {
			return a, serr
		}
		p := OIDCProvider{
			ID:           id,
			Label:        env(up+"LABEL", id),
			Issuer:       env(up+"ISSUER", ""),
			ClientID:     env(up+"CLIENT_ID", ""),
			ClientSecret: secret,
			Scopes:       strings.Fields(env(up+"SCOPES", "openid profile email")),
		}
		if p.Issuer == "" || p.ClientID == "" {
			return a, fmt.Errorf("OIDC provider %q needs %sISSUER and %sCLIENT_ID", id, up, up)
		}
		a.OIDC = append(a.OIDC, p)
	}
	if a.AdminRequiresSSO, err = envBool("REDROP_ADMIN_REQUIRE_OIDC", false); err != nil {
		return a, err
	}
	if a.AdminRequiresSSO && len(a.OIDC) == 0 {
		return a, fmt.Errorf("REDROP_ADMIN_REQUIRE_OIDC needs at least one OIDC provider")
	}
	if !a.PasswordLogin && len(a.OIDC) == 0 {
		return a, fmt.Errorf("REDROP_PASSWORD_LOGIN=false needs at least one OIDC provider")
	}
	return a, nil
}

// parseAbuseContact turns REDROP_ABUSE_CONTACT into a security.txt
// Contact URI (RFC 9116): an email address becomes mailto:, and a URL must
// be https. Spaces and line breaks are refused, so the value can't add
// lines to the file.
func parseAbuseContact(raw string) (string, error) {
	if raw == "" {
		return "", nil
	}
	bad := fmt.Errorf("REDROP_ABUSE_CONTACT must be an email address, a mailto: URI, or an https:// URL (got %q)", raw)
	if strings.ContainsFunc(raw, func(r rune) bool { return r <= ' ' || r == 0x7f }) {
		return "", bad
	}
	addr, isMail := strings.CutPrefix(raw, "mailto:")
	if !isMail && !strings.Contains(raw, "://") {
		addr, isMail = raw, true
	}
	if isMail {
		a, err := mail.ParseAddress(addr)
		if err != nil || a.Address != addr || a.Name != "" {
			return "", bad
		}
		return "mailto:" + addr, nil
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil {
		return "", bad
	}
	return u.String(), nil
}

// parseNotifyURL checks REDROP_NOTIFY_URL: an absolute http(s) URL without
// credentials ("" = notifications off).
func parseNotifyURL(raw string) (string, error) {
	if raw == "" {
		return "", nil
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil {
		return "", fmt.Errorf("REDROP_NOTIFY_URL must be an http:// or https:// URL without credentials (put a bearer token in REDROP_NOTIFY_TOKEN_FILE)")
	}
	return u.String(), nil
}

// maxTrustedHops bounds REDROP_TRUSTED_HOPS; real proxy chains are short.
const maxTrustedHops = 10

// Widest trusted-proxy ranges that do not draw a warning with
// X-Forwarded-For. A wider range is likely a whole CDN or cloud network.
const (
	maxQuietProxyBitsV4 = 24
	maxQuietProxyBitsV6 = 48
)

// Warnings lists settings that load but weaken a protection; the server
// logs them at startup.
//
// Without REDROP_TRUSTED_HOPS, the client address is the first untrusted
// X-Forwarded-For hop from the right. Anyone who can send requests from
// inside a trusted range, such as a CDN worker inside the CDN's published
// ranges, can then put any address in front of it, and every per-client
// limit sees a new client. With a hop count the ranges no longer decide
// which entry is read, so there is nothing to warn about.
func (c *Config) Warnings() []string {
	var out []string
	if c.Abuse.NotifyToken != "" && strings.HasPrefix(c.Abuse.NotifyURL, "http://") && !loopbackURL(c.Abuse.NotifyURL) {
		out = append(out, "REDROP_NOTIFY_URL is plain http:// to a host other than this one, and REDROP_NOTIFY_TOKEN_FILE is set: the bearer token crosses the network unencrypted. Use https://")
	}
	return append(out, c.Clients.proxyWarnings()...)
}

// loopbackURL reports a URL whose host is localhost or a loopback address.
func loopbackURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	h := u.Hostname()
	ip := net.ParseIP(h)
	return h == "localhost" || (ip != nil && ip.IsLoopback())
}

func (c Clients) proxyWarnings() []string {
	if http.CanonicalHeaderKey(c.IPHeader) != "X-Forwarded-For" || c.TrustedHops > 0 {
		return nil
	}
	var wide []string
	for _, n := range c.TrustedProxies {
		ones, bits := n.Mask.Size()
		if (bits == 32 && ones < maxQuietProxyBitsV4) || (bits == 128 && ones < maxQuietProxyBitsV6) {
			wide = append(wide, n.String())
		}
	}
	if len(wide) == 0 {
		return nil
	}
	return []string{fmt.Sprintf("REDROP_TRUSTED_PROXIES has ranges wider than a /%d (IPv4) or /%d (IPv6) while REDROP_CLIENT_IP_HEADER is X-Forwarded-For: %s. "+
		"Anyone who can send requests from inside them (for example a CDN worker) can choose the client address that rate limits see. "+
		"Set REDROP_TRUSTED_HOPS to the number of proxies that append to X-Forwarded-For (2 for Cloudflare in front of a reverse proxy), or trust only your own reverse proxy",
		maxQuietProxyBitsV4, maxQuietProxyBitsV6, strings.Join(wide, ", "))}
}

// ContentHost returns the bare content domain (no port).
func (c *Config) ContentHost() string { return c.ContentURL.Hostname() }

// ArtifactURL builds https://<slug>.<content-domain>[:port]/.
func (c *Config) ArtifactURL(slug string) string {
	host := slug + "." + c.ContentURL.Hostname()
	if p := c.ContentURL.Port(); p != "" {
		host += ":" + p
	}
	return c.ContentURL.Scheme + "://" + host + "/"
}

// ContentFrameSource is the CSP source matching every artifact origin.
func (c *Config) ContentFrameSource() string {
	host := "*." + c.ContentURL.Hostname()
	if p := c.ContentURL.Port(); p != "" {
		host += ":" + p
	}
	return c.ContentURL.Scheme + "://" + host
}

// PublicOrigin returns scheme://host[:port] of the dashboard.
func (c *Config) PublicOrigin() string { return c.PublicURL.Scheme + "://" + c.PublicURL.Host }

// E2ELink returns the link of an end-to-end encrypted artifact without its
// key: the intake page on the app origin (DESIGN.md "End-to-end encrypted
// links", "Keys and links"). The key goes in its fragment.
func (c *Config) E2ELink(slug string) string { return c.PublicOrigin() + api.E2EIntakePrefix + slug }
