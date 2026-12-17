package config

import (
	"strings"
	"testing"
	"time"
)

func TestOpenUploadLimit(t *testing.T) {
	t.Setenv("REDROP_PUBLIC_URL", "https://redrop.example.com")
	t.Setenv("REDROP_CONTENT_URL", "https://usercontent.example")
	c, err := Load()
	if err != nil || c.Storage.MaxOpenUploads != 8 {
		t.Fatalf("default: %+v, %v", c, err)
	}
	t.Setenv("REDROP_MAX_OPEN_UPLOADS", "3")
	c, err = Load()
	if err != nil || c.Storage.MaxOpenUploads != 3 {
		t.Fatalf("override: %+v, %v", c, err)
	}
	for _, value := range []string{"0", "-1", "many", "1.5"} {
		t.Setenv("REDROP_MAX_OPEN_UPLOADS", value)
		if _, err := Load(); err == nil || !strings.Contains(err.Error(), "REDROP_MAX_OPEN_UPLOADS") {
			t.Fatalf("%q: %v", value, err)
		}
	}
}

func TestContentMissLimits(t *testing.T) {
	t.Setenv("REDROP_PUBLIC_URL", "https://redrop.example.com")
	t.Setenv("REDROP_CONTENT_URL", "https://usercontent.example")
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if c.ContentMisses.Burst != 30 || c.ContentMisses.PerMinute != 5 {
		t.Fatalf("defaults: burst=%d perMinute=%d", c.ContentMisses.Burst, c.ContentMisses.PerMinute)
	}

	t.Setenv("REDROP_CONTENT_MISS_BURST", "100")
	t.Setenv("REDROP_CONTENT_MISS_PER_MINUTE", "12")
	if c, err = Load(); err != nil || c.ContentMisses.Burst != 100 || c.ContentMisses.PerMinute != 12 {
		t.Fatalf("overrides: %+v %v", c, err)
	}

	for key, bad := range map[string]string{
		"REDROP_CONTENT_MISS_BURST":      "0",
		"REDROP_CONTENT_MISS_PER_MINUTE": "-1",
	} {
		t.Run(key, func(t *testing.T) {
			for _, v := range []string{bad, "lots", "1.5"} {
				t.Setenv(key, v)
				if _, err := Load(); err == nil || !strings.Contains(err.Error(), key) {
					t.Fatalf("%s=%q: err %v, want an error naming the variable", key, v, err)
				}
			}
		})
	}
}

func TestFeedbackLimits(t *testing.T) {
	t.Setenv("REDROP_PUBLIC_URL", "https://redrop.example.com")
	t.Setenv("REDROP_CONTENT_URL", "https://usercontent.example")
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if c.Feedback.Burst != 5 || c.Feedback.PerMinute != 1 || c.Feedback.MaxPerArtifact != 500 {
		t.Fatalf("defaults: burst=%d perMinute=%d max=%d", c.Feedback.Burst, c.Feedback.PerMinute, c.Feedback.MaxPerArtifact)
	}
	t.Setenv("REDROP_FEEDBACK_BURST", "2")
	t.Setenv("REDROP_FEEDBACK_PER_MINUTE", "3")
	t.Setenv("REDROP_FEEDBACK_MAX_PER_ARTIFACT", "50")
	if c, err = Load(); err != nil || c.Feedback.Burst != 2 || c.Feedback.PerMinute != 3 || c.Feedback.MaxPerArtifact != 50 {
		t.Fatalf("overrides: %+v %v", c, err)
	}
	for _, key := range []string{"REDROP_FEEDBACK_BURST", "REDROP_FEEDBACK_PER_MINUTE", "REDROP_FEEDBACK_MAX_PER_ARTIFACT"} {
		t.Run(key, func(t *testing.T) {
			for _, v := range []string{"0", "-1", "lots"} {
				t.Setenv(key, v)
				if _, err := Load(); err == nil || !strings.Contains(err.Error(), key) {
					t.Fatalf("%s=%q: err %v, want an error naming the variable", key, v, err)
				}
			}
		})
	}
}

func TestReviewLimits(t *testing.T) {
	t.Setenv("REDROP_PUBLIC_URL", "https://redrop.example.com")
	t.Setenv("REDROP_CONTENT_URL", "https://usercontent.example")
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if c.Review.Burst != 10 || c.Review.PerMinute != 30 || c.Review.MaxWaits != 64 || c.Review.MaxWaitsPerUser != 4 || c.Review.MaxWaitsPerArtifact != 4 {
		t.Fatalf("defaults: burst=%d perMinute=%d waits=%d per user=%d per artifact=%d", c.Review.Burst, c.Review.PerMinute, c.Review.MaxWaits, c.Review.MaxWaitsPerUser, c.Review.MaxWaitsPerArtifact)
	}
	t.Setenv("REDROP_REVIEW_MAX_WAITS_PER_USER", "2")
	t.Setenv("REDROP_REVIEW_MAX_WAITS_PER_ARTIFACT", "3")
	if c, err = Load(); err != nil || c.Review.MaxWaitsPerUser != 2 || c.Review.MaxWaitsPerArtifact != 3 {
		t.Fatalf("overrides: %+v %v", c, err)
	}
	for _, key := range []string{"REDROP_REVIEW_BURST", "REDROP_REVIEW_PER_MINUTE", "REDROP_REVIEW_MAX_WAITS", "REDROP_REVIEW_MAX_WAITS_PER_USER", "REDROP_REVIEW_MAX_WAITS_PER_ARTIFACT"} {
		t.Run(key, func(t *testing.T) {
			for _, v := range []string{"0", "-1", "lots"} {
				t.Setenv(key, v)
				if _, err := Load(); err == nil || !strings.Contains(err.Error(), key) {
					t.Fatalf("%s=%q: err %v, want an error naming the variable", key, v, err)
				}
			}
		})
	}
}

func TestLiveLimits(t *testing.T) {
	t.Setenv("REDROP_PUBLIC_URL", "https://redrop.example.com")
	t.Setenv("REDROP_CONTENT_URL", "https://usercontent.example")
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if c.Live.Lease != time.Minute || c.Live.KeepAlive != 20*time.Second || c.Live.MaxStreams != 1000 || c.Live.MaxStreamsPerArtifact != 100 {
		t.Fatalf("defaults: lease=%s keepalive=%s max=%d per artifact=%d", c.Live.Lease, c.Live.KeepAlive, c.Live.MaxStreams, c.Live.MaxStreamsPerArtifact)
	}
	t.Setenv("REDROP_LIVE_LEASE", "2m")
	t.Setenv("REDROP_LIVE_KEEPALIVE", "15s")
	t.Setenv("REDROP_LIVE_MAX_STREAMS", "10")
	t.Setenv("REDROP_LIVE_MAX_STREAMS_PER_ARTIFACT", "3")
	if c, err = Load(); err != nil || c.Live.Lease != 2*time.Minute || c.Live.KeepAlive != 15*time.Second || c.Live.MaxStreams != 10 || c.Live.MaxStreamsPerArtifact != 3 {
		t.Fatalf("overrides: %+v %v", c, err)
	}
	bad := map[string][]string{
		// Cloudflare cuts idle connections at about 100 s; keep-alives
		// must come in under 30 s.
		"REDROP_LIVE_KEEPALIVE":                {"30s", "0s", "500ms", "20"},
		"REDROP_LIVE_LEASE":                    {"10s", "11m", "soon"},
		"REDROP_LIVE_MAX_STREAMS":              {"0", "-1", "lots"},
		"REDROP_LIVE_MAX_STREAMS_PER_ARTIFACT": {"0", "x"},
	}
	for key, values := range bad {
		t.Run(key, func(t *testing.T) {
			for _, v := range values {
				t.Setenv(key, v)
				if _, err := Load(); err == nil || !strings.Contains(err.Error(), key) {
					t.Fatalf("%s=%q: err %v, want an error naming the variable", key, v, err)
				}
			}
		})
	}
}

// A trusted range wider than a /24 or /48 with X-Forwarded-For lets anyone
// inside it choose the client address (security review A4). One warning
// names every such range.
func TestWideTrustedProxyWarning(t *testing.T) {
	t.Setenv("REDROP_PUBLIC_URL", "https://redrop.example.com")
	t.Setenv("REDROP_CONTENT_URL", "https://usercontent.example")
	cases := []struct {
		proxies, header, hops string
		wide                  []string
	}{
		{"127.0.0.1/32,::1/128", "", "", nil},
		{"192.0.2.0/24,2001:db8:1::/48", "X-Forwarded-For", "", nil},
		{"192.0.2.10", "x-forwarded-for", "", nil},
		{"198.51.100.0/23", "X-Forwarded-For", "", []string{"198.51.100.0/23"}},
		{"10.0.0.0/8,2001:db8::/32,127.0.0.1", "", "0", []string{"10.0.0.0/8", "2001:db8::/32"}},
		{"10.0.0.0/8,2001:db8::/32", "CF-Connecting-IP", "", nil},
		// A hop count reads a fixed entry, so wide ranges no longer matter.
		{"10.0.0.0/8,2001:db8::/32,127.0.0.1", "", "2", nil},
	}
	for _, c := range cases {
		t.Setenv("REDROP_TRUSTED_PROXIES", c.proxies)
		t.Setenv("REDROP_CLIENT_IP_HEADER", c.header)
		t.Setenv("REDROP_TRUSTED_HOPS", c.hops)
		cfg, err := Load()
		if err != nil {
			t.Fatal(err)
		}
		got := cfg.Warnings()
		if len(c.wide) == 0 {
			if len(got) != 0 {
				t.Errorf("%s with %q: unexpected warnings %q", c.proxies, c.header, got)
			}
			continue
		}
		if len(got) != 1 || !strings.Contains(got[0], strings.Join(c.wide, ", ")+".") || !strings.Contains(got[0], "REDROP_TRUSTED_HOPS") {
			t.Errorf("%s with %q: warnings %q, want one naming %v and the remedy", c.proxies, c.header, got, c.wide)
		}
	}
}

func TestAPIDocsSetting(t *testing.T) {
	t.Setenv("REDROP_PUBLIC_URL", "https://redrop.example.com")
	t.Setenv("REDROP_CONTENT_URL", "https://usercontent.example")
	if c, err := Load(); err != nil || c.APIDocs {
		t.Fatalf("default: docs=%v err=%v, want off", c != nil && c.APIDocs, err)
	}
	t.Setenv("REDROP_API_DOCS", "true")
	if c, err := Load(); err != nil || !c.APIDocs {
		t.Fatalf("REDROP_API_DOCS=true: %v", err)
	}
	t.Setenv("REDROP_API_DOCS", "sometimes")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "REDROP_API_DOCS") {
		t.Fatalf("invalid value: %v", err)
	}
}

func TestMarketingPageSetting(t *testing.T) {
	t.Setenv("REDROP_PUBLIC_URL", "https://redrop.example.com")
	t.Setenv("REDROP_CONTENT_URL", "https://usercontent.example")
	if c, err := Load(); err != nil || c.MarketingPage {
		t.Fatalf("default: marketing=%v err=%v, want off", c != nil && c.MarketingPage, err)
	}
	t.Setenv("REDROP_MARKETING_PAGE", "true")
	if c, err := Load(); err != nil || !c.MarketingPage {
		t.Fatalf("REDROP_MARKETING_PAGE=true: %v", err)
	}
	t.Setenv("REDROP_MARKETING_PAGE", "false")
	if c, err := Load(); err != nil || c.MarketingPage {
		t.Fatalf("REDROP_MARKETING_PAGE=false: marketing=%v err=%v", c != nil && c.MarketingPage, err)
	}
	t.Setenv("REDROP_MARKETING_PAGE", "yes please")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "REDROP_MARKETING_PAGE") {
		t.Fatalf("invalid value: %v", err)
	}
}

func TestTrustedHopsSetting(t *testing.T) {
	t.Setenv("REDROP_PUBLIC_URL", "https://redrop.example.com")
	t.Setenv("REDROP_CONTENT_URL", "https://usercontent.example")
	if c, err := Load(); err != nil || c.Clients.TrustedHops != 0 {
		t.Fatalf("default: %v %v", c, err)
	}
	t.Setenv("REDROP_TRUSTED_HOPS", "2")
	if c, err := Load(); err != nil || c.Clients.TrustedHops != 2 {
		t.Fatalf("REDROP_TRUSTED_HOPS=2: %v", err)
	}
	for _, bad := range []string{"-1", "two", "1.5", "11"} {
		t.Setenv("REDROP_TRUSTED_HOPS", bad)
		if _, err := Load(); err == nil || !strings.Contains(err.Error(), "REDROP_TRUSTED_HOPS") {
			t.Errorf("REDROP_TRUSTED_HOPS=%q: err %v, want an error naming the variable", bad, err)
		}
	}
	// Hops count X-Forwarded-For entries; a single-value header has none.
	t.Setenv("REDROP_TRUSTED_HOPS", "1")
	t.Setenv("REDROP_CLIENT_IP_HEADER", "CF-Connecting-IP")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "X-Forwarded-For") {
		t.Fatalf("hops with CF-Connecting-IP: %v", err)
	}
}

// The dashboard and the content domain must be different sites: a shared
// registrable domain is refused at startup. IP addresses, localhost and
// hosts directly under a public suffix are their own sites, so the
// loopback and LAN development setups keep working.
func TestContentDomainIsAnotherSite(t *testing.T) {
	for _, tc := range []struct {
		public, content string
		ok              bool
	}{
		{"https://redrop.example.com", "https://usercontent.example", true},
		{"http://127.0.0.1:8080", "http://localhost:8080", true},
		{"http://192.0.2.10:8080", "http://192-0-2-10.sslip.io:8080", true},
		{"http://[2001:db8::1]:8080", "http://usercontent.example", true},
		{"http://app.test", "http://content.test", true},
		{"http://localhost:8080", "http://usercontent.localhost:8080", true},
		{"https://redrop.github.io", "https://usercontent.github.io", true},
		{"https://redrop.example.com", "https://usercontent.example.com", false},
		{"https://example.com", "https://usercontent.example.com", false},
		{"https://redrop.example.com", "https://u.redrop.example.com", false},
		{"https://share.example.co.uk", "https://files.example.co.uk", false},
	} {
		t.Setenv("REDROP_PUBLIC_URL", tc.public)
		t.Setenv("REDROP_CONTENT_URL", tc.content)
		_, err := Load()
		if tc.ok && err != nil {
			t.Errorf("%s with %s: %v", tc.public, tc.content, err)
		}
		if !tc.ok && (err == nil || !strings.Contains(err.Error(), "different registrable domains")) {
			t.Errorf("%s with %s: %v, want a refusal", tc.public, tc.content, err)
		}
	}
}
