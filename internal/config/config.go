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

type Config struct {
	Listen     string
	DataDir    string
	PublicURL  *url.URL // dashboard/API origin
	ContentURL *url.URL // content base; artifacts live at <slug>.<host>

	// Insecure disables Secure cookies and the __Host- prefix (plain HTTP dev only).
	Insecure bool

	DefaultTTL        time.Duration
	DefaultNever      bool
	MaxTTL            time.Duration // 0 = unlimited, never allowed
	AllowNever        bool
	ExpiredRetention  time.Duration
	MaxVersionBytes   int64
	MaxTotalBytes     int64
	DefaultQuotaBytes int64
	MaxFiles          int
	MaxOpenUploads    int // per user, including expired sessions awaiting cleanup
	ChunkSize         int64
	KeepVersions      int // 0 = unlimited

	// InfoButtonDefault shows the info button (and, for HTML artifacts and
	// bundles, the viewer frame) on artifacts that have no explicit setting
	// of their own; file pages show the panel natively.
	InfoButtonDefault bool

	ViewWindowLimited  time.Duration
	ViewWindowPassword time.Duration

	// Artifact-host misses (unknown, deleted, or unavailable slugs) allowed
	// per client network: a burst, then a steady refill per minute.
	ContentMissBurst     int
	ContentMissPerMinute int

	// Viewer feedback (DESIGN.md "Viewer feedback"): comments a client
	// may post (a burst, then a refill per minute), and the most comments
	// one artifact keeps.
	FeedbackBurst          int
	FeedbackPerMinute      int
	FeedbackMaxPerArtifact int

	// Review guides (DESIGN.md "Review guides"): reviewer requests a client
	// network may make to the review endpoints (a burst, then a refill per
	// minute), and the most owner long polls waiting at once: on the
	// server, per user and per artifact.
	ReviewBurst               int
	ReviewPerMinute           int
	ReviewMaxWaits            int
	ReviewMaxWaitsPerUser     int
	ReviewMaxWaitsPerArtifact int

	// Abuse handling (DESIGN.md "Abuse handling"). AbuseContact is the
	// security.txt contact as a URI (mailto: or https:), "" when unset.
	AbuseContact string
	// ReportsPerHour is how many reports a client network may file;
	// ReportsMaxOpen and ReportsMaxOpenPerArtifact cap open visitor reports.
	ReportsPerHour            int
	ReportsMaxOpen            int
	ReportsMaxOpenPerArtifact int
	// NotifyURL receives a JSON POST for every new report ("" = off), with
	// NotifyToken as a bearer token when set. Neither is ever logged.
	NotifyURL   string
	NotifyToken string

	// Live reload (DESIGN.md "Live reload"): how long a watch session's
	// lease lasts, how often an open stream sends a keep-alive (under
	// Cloudflare's idle cut), and how many streams may be open on the
	// server and per artifact.
	LiveLease                 time.Duration
	LiveKeepAlive             time.Duration
	LiveMaxStreams            int
	LiveMaxStreamsPerArtifact int

	TrustedProxies []*net.IPNet
	ClientIPHeader string // honoured only from trusted proxies
	// TrustedHops (REDROP_TRUSTED_HOPS) is how many proxies append to
	// X-Forwarded-For before redrop; 0 walks the header past trusted
	// addresses instead.
	TrustedHops   int
	CountryHeader string

	OIDC             []OIDCProvider
	PasswordLogin    bool
	AdminRequiresSSO bool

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

	// Tunnels are the limits of `redrop tunnel` (tunnel.go).
	Tunnels Tunnels

	// Mail (DESIGN.md "Email"). SMTP is nil-equivalent when SMTPAddr is
	// empty: mail is off and every mail feature degrades to today's
	// behavior.
	SMTPAddr     string
	SMTPTLS      string // starttls | implicit | plain
	SMTPUsername string
	SMTPPassword string // from REDROP_SMTP_PASSWORD_FILE; never logged
	SMTPCAFile   string
	MailFrom     string // address, optionally with a display name
	// NotifyEmail is the comma-separated list of report-alert recipients.
	NotifyEmail []string
	// AlertInterval is the minimum gap between two report-alert emails to
	// the same address.
	AlertInterval time.Duration
	// MailInsecurePlain allows REDROP_SMTP_TLS=plain. Tests only.
	MailInsecurePlain bool

	SecretFile string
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
	var err error
	if c.PublicURL, err = parseOrigin("REDROP_PUBLIC_URL", "http://localhost:8080"); err != nil {
		return nil, err
	}
	if c.ContentURL, err = parseOrigin("REDROP_CONTENT_URL", ""); err != nil {
		return nil, err
	}
	if c.PublicURL.Hostname() == c.ContentURL.Hostname() || strings.HasSuffix(c.PublicURL.Hostname(), "."+c.ContentURL.Hostname()) {
		return nil, fmt.Errorf("REDROP_PUBLIC_URL must not be the content domain or one of its subdomains")
	}
	if site := registrableDomain(c.PublicURL.Hostname()); site == registrableDomain(c.ContentURL.Hostname()) {
		return nil, fmt.Errorf("REDROP_PUBLIC_URL and REDROP_CONTENT_URL must be on different registrable domains (both are under %s): "+
			"artifact pages would be same-site with the dashboard", site)
	}
	if c.Insecure, err = envBool("REDROP_INSECURE_COOKIES", c.PublicURL.Scheme == "http"); err != nil {
		return nil, err
	}

	if c.DefaultTTL, c.DefaultNever, err = envDuration("REDROP_DEFAULT_TTL", "7d"); err != nil {
		return nil, err
	}
	var maxNever bool
	if c.MaxTTL, maxNever, err = envDuration("REDROP_MAX_TTL", "never"); err != nil {
		return nil, err
	}
	if maxNever {
		c.MaxTTL = 0
	}
	if c.AllowNever, err = envBool("REDROP_ALLOW_NEVER", maxNever); err != nil {
		return nil, err
	}
	if c.ExpiredRetention, _, err = envDuration("REDROP_EXPIRED_RETENTION", "72h"); err != nil {
		return nil, err
	}
	if c.ViewWindowLimited, _, err = envDuration("REDROP_VIEW_WINDOW_LIMITED", "1h"); err != nil {
		return nil, err
	}
	if c.ViewWindowPassword, _, err = envDuration("REDROP_VIEW_WINDOW_PASSWORD", "12h"); err != nil {
		return nil, err
	}
	if c.MaxVersionBytes, err = envBytes("REDROP_MAX_VERSION_SIZE", "500MB"); err != nil {
		return nil, err
	}
	if c.MaxTotalBytes, err = envBytes("REDROP_MAX_TOTAL_SIZE", "50GB"); err != nil {
		return nil, err
	}
	if c.DefaultQuotaBytes, err = envBytes("REDROP_DEFAULT_QUOTA", "10GB"); err != nil {
		return nil, err
	}
	if c.ChunkSize, err = envBytes("REDROP_CHUNK_SIZE", "32MiB"); err != nil {
		return nil, err
	}
	if c.InfoButtonDefault, err = envBool("REDROP_INFO_BUTTON_DEFAULT", true); err != nil {
		return nil, err
	}
	if c.MaxFiles, err = strconv.Atoi(env("REDROP_MAX_FILES", "20000")); err != nil {
		return nil, fmt.Errorf("REDROP_MAX_FILES: %w", err)
	}
	if c.MaxOpenUploads, err = envPositiveInt("REDROP_MAX_OPEN_UPLOADS", "8"); err != nil {
		return nil, err
	}
	if c.KeepVersions, err = strconv.Atoi(env("REDROP_KEEP_VERSIONS", "0")); err != nil {
		return nil, fmt.Errorf("REDROP_KEEP_VERSIONS: %w", err)
	}
	if c.ContentMissBurst, err = envPositiveInt("REDROP_CONTENT_MISS_BURST", "30"); err != nil {
		return nil, err
	}
	if c.ContentMissPerMinute, err = envPositiveInt("REDROP_CONTENT_MISS_PER_MINUTE", "5"); err != nil {
		return nil, err
	}
	if c.FeedbackBurst, err = envPositiveInt("REDROP_FEEDBACK_BURST", "5"); err != nil {
		return nil, err
	}
	if c.FeedbackPerMinute, err = envPositiveInt("REDROP_FEEDBACK_PER_MINUTE", "1"); err != nil {
		return nil, err
	}
	if c.FeedbackMaxPerArtifact, err = envPositiveInt("REDROP_FEEDBACK_MAX_PER_ARTIFACT", "500"); err != nil {
		return nil, err
	}
	if c.ReviewBurst, err = envPositiveInt("REDROP_REVIEW_BURST", "10"); err != nil {
		return nil, err
	}
	if c.ReviewPerMinute, err = envPositiveInt("REDROP_REVIEW_PER_MINUTE", "30"); err != nil {
		return nil, err
	}
	if c.ReviewMaxWaits, err = envPositiveInt("REDROP_REVIEW_MAX_WAITS", "64"); err != nil {
		return nil, err
	}
	if c.ReviewMaxWaitsPerUser, err = envPositiveInt("REDROP_REVIEW_MAX_WAITS_PER_USER", "4"); err != nil {
		return nil, err
	}
	if c.ReviewMaxWaitsPerArtifact, err = envPositiveInt("REDROP_REVIEW_MAX_WAITS_PER_ARTIFACT", "4"); err != nil {
		return nil, err
	}
	if c.LiveLease, err = envDurationIn("REDROP_LIVE_LEASE", "60s", 15*time.Second, 10*time.Minute); err != nil {
		return nil, err
	}
	if c.LiveKeepAlive, err = envDurationIn("REDROP_LIVE_KEEPALIVE", "20s", time.Second, 29*time.Second); err != nil {
		return nil, err
	}
	if c.LiveMaxStreams, err = envPositiveInt("REDROP_LIVE_MAX_STREAMS", "1000"); err != nil {
		return nil, err
	}
	if c.LiveMaxStreamsPerArtifact, err = envPositiveInt("REDROP_LIVE_MAX_STREAMS_PER_ARTIFACT", "100"); err != nil {
		return nil, err
	}

	if c.AbuseContact, err = parseAbuseContact(env("REDROP_ABUSE_CONTACT", "")); err != nil {
		return nil, err
	}
	if c.ReportsPerHour, err = envPositiveInt("REDROP_REPORTS_PER_HOUR", "5"); err != nil {
		return nil, err
	}
	if c.ReportsMaxOpen, err = envPositiveInt("REDROP_REPORTS_MAX_OPEN", "1000"); err != nil {
		return nil, err
	}
	if c.ReportsMaxOpenPerArtifact, err = envPositiveInt("REDROP_REPORTS_MAX_OPEN_PER_ARTIFACT", "20"); err != nil {
		return nil, err
	}
	if c.NotifyURL, err = parseNotifyURL(env("REDROP_NOTIFY_URL", "")); err != nil {
		return nil, err
	}
	if f := env("REDROP_NOTIFY_TOKEN_FILE", ""); f != "" {
		if c.NotifyURL == "" {
			return nil, fmt.Errorf("REDROP_NOTIFY_TOKEN_FILE needs REDROP_NOTIFY_URL")
		}
		if c.NotifyToken, err = readSecret("", "REDROP_NOTIFY_TOKEN_FILE"); err != nil {
			return nil, err
		}
		if c.NotifyToken == "" || strings.ContainsAny(c.NotifyToken, "\r\n") {
			return nil, fmt.Errorf("REDROP_NOTIFY_TOKEN_FILE must hold one non-empty line")
		}
	}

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
			return nil, fmt.Errorf("REDROP_TRUSTED_PROXIES: %w", perr)
		}
		c.TrustedProxies = append(c.TrustedProxies, n)
	}
	c.ClientIPHeader = env("REDROP_CLIENT_IP_HEADER", "X-Forwarded-For")
	if c.TrustedHops, err = strconv.Atoi(env("REDROP_TRUSTED_HOPS", "0")); err != nil || c.TrustedHops < 0 || c.TrustedHops > maxTrustedHops {
		return nil, fmt.Errorf("REDROP_TRUSTED_HOPS must be a whole number from 0 to %d (got %q)", maxTrustedHops, env("REDROP_TRUSTED_HOPS", "0"))
	}
	if c.TrustedHops > 0 && http.CanonicalHeaderKey(c.ClientIPHeader) != "X-Forwarded-For" {
		return nil, fmt.Errorf("REDROP_TRUSTED_HOPS counts X-Forwarded-For entries; it needs REDROP_CLIENT_IP_HEADER=X-Forwarded-For (got %q)", c.ClientIPHeader)
	}
	c.CountryHeader = env("REDROP_COUNTRY_HEADER", "CF-IPCountry")

	if c.PasswordLogin, err = envBool("REDROP_PASSWORD_LOGIN", true); err != nil {
		return nil, err
	}
	for _, id := range strings.FieldsFunc(env("REDROP_OIDC_PROVIDERS", ""), func(r rune) bool { return r == ',' || r == ' ' }) {
		id = strings.ToLower(id)
		up := "REDROP_OIDC_" + strings.ToUpper(strings.ReplaceAll(id, "-", "_")) + "_"
		secret, serr := readSecret(up+"CLIENT_SECRET", up+"CLIENT_SECRET_FILE")
		if serr != nil {
			return nil, serr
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
			return nil, fmt.Errorf("OIDC provider %q needs %sISSUER and %sCLIENT_ID", id, up, up)
		}
		c.OIDC = append(c.OIDC, p)
	}
	if c.AdminRequiresSSO, err = envBool("REDROP_ADMIN_REQUIRE_OIDC", false); err != nil {
		return nil, err
	}
	if c.AdminRequiresSSO && len(c.OIDC) == 0 {
		return nil, fmt.Errorf("REDROP_ADMIN_REQUIRE_OIDC needs at least one OIDC provider")
	}
	if !c.PasswordLogin && len(c.OIDC) == 0 {
		return nil, fmt.Errorf("REDROP_PASSWORD_LOGIN=false needs at least one OIDC provider")
	}
	if c.APIDocs, err = envBool("REDROP_API_DOCS", false); err != nil {
		return nil, err
	}
	if c.MarketingPage, err = envBool("REDROP_MARKETING_PAGE", false); err != nil {
		return nil, err
	}
	if c.Tunnels, err = loadTunnels(); err != nil {
		return nil, err
	}
	if err := c.loadMail(); err != nil {
		return nil, err
	}
	return c, nil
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
	if c.NotifyToken != "" && strings.HasPrefix(c.NotifyURL, "http://") && !loopbackURL(c.NotifyURL) {
		out = append(out, "REDROP_NOTIFY_URL is plain http:// to a host other than this one, and REDROP_NOTIFY_TOKEN_FILE is set: the bearer token crosses the network unencrypted. Use https://")
	}
	return append(out, c.proxyWarnings()...)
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

func (c *Config) proxyWarnings() []string {
	if http.CanonicalHeaderKey(c.ClientIPHeader) != "X-Forwarded-For" || c.TrustedHops > 0 {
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
