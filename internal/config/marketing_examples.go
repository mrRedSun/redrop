package config

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/url"
	"os"
	"path"
	"strings"

	"github.com/mrRedSun/redrop/internal/e2e"
	"github.com/mrRedSun/redrop/internal/ids"
	"github.com/mrRedSun/redrop/pkg/api"
)

// MarketingExampleLink is one configured live example link loaded from
// REDROP_MARKETING_EXAMPLES_FILE for the /examples gallery page.
type MarketingExampleLink struct {
	URL        string `json:"url"`
	Passphrase string `json:"passphrase,omitempty"`
}

// marketingExampleE2E maps every valid catalog ID in /examples to whether its
// live URL uses the app-origin E2E intake format (PublicURL/e/<slug>#k=...)
// rather than an artifact subdomain (<slug>.ContentURL).
var marketingExampleE2E = map[string]bool{
	"html-report":   false,
	"markdown-doc":  false,
	"bundle-site":   false,
	"bundle-code":   false,
	"file-image":    false,
	"file-media":    false,
	"file-code":     false,
	"review-guide":  false,
	"e2e-encrypted": true,
	"password-gate": false,
	"tunnel-live":   false,
}

// KnownMarketingExampleIDs returns a copy of the valid example catalog IDs
// mapped to whether each requires an end-to-end encrypted link.
func KnownMarketingExampleIDs() map[string]bool {
	out := make(map[string]bool, len(marketingExampleE2E))
	for id, isE2E := range marketingExampleE2E {
		out[id] = isE2E
	}
	return out
}

func (c *Config) loadMarketingExamples(file string) (map[string]MarketingExampleLink, error) {
	raw, err := os.ReadFile(file)
	if err != nil {
		return nil, fmt.Errorf("REDROP_MARKETING_EXAMPLES_FILE: %w", err)
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	var parsed map[string]MarketingExampleLink
	if err := dec.Decode(&parsed); err != nil {
		return nil, fmt.Errorf("REDROP_MARKETING_EXAMPLES_FILE: %w", err)
	}
	if parsed == nil {
		return nil, fmt.Errorf("REDROP_MARKETING_EXAMPLES_FILE: expected a JSON object")
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		return nil, fmt.Errorf("REDROP_MARKETING_EXAMPLES_FILE: unexpected trailing JSON data")
	}

	out := make(map[string]MarketingExampleLink, len(parsed))
	for id, link := range parsed {
		isE2E, ok := marketingExampleE2E[id]
		if !ok {
			return nil, fmt.Errorf("REDROP_MARKETING_EXAMPLES_FILE: unknown example id %q", id)
		}
		if err := c.validateMarketingExampleURL(id, link.URL, isE2E); err != nil {
			return nil, fmt.Errorf("REDROP_MARKETING_EXAMPLES_FILE: %s: %w", id, err)
		}
		if strings.ContainsFunc(link.Passphrase, func(r rune) bool { return r < 0x20 || r == 0x7f }) {
			return nil, fmt.Errorf("REDROP_MARKETING_EXAMPLES_FILE: %s: passphrase must not contain control characters", id)
		}
		out[id] = link
	}
	return out, nil
}

func (c *Config) validateMarketingExampleURL(id, raw string, isE2E bool) error {
	if raw == "" || strings.ContainsFunc(raw, func(r rune) bool { return r <= ' ' || r == 0x7f }) {
		return fmt.Errorf("url must be a non-empty URL without whitespace or control characters")
	}
	u, err := url.Parse(raw)
	if err != nil {
		return fmt.Errorf("invalid url %q: %w", raw, err)
	}
	if u.User != nil {
		return fmt.Errorf("url must not contain userinfo")
	}
	if (u.Scheme != "http" && u.Scheme != "https") || u.Opaque != "" || u.Host == "" {
		return fmt.Errorf("url must use http or https with a host")
	}

	if isE2E {
		if u.Scheme != c.PublicURL.Scheme || strings.ToLower(u.Host) != c.PublicURL.Host {
			return fmt.Errorf("e2e example %q must use the app origin %s", id, c.PublicOrigin())
		}
		if u.ForceQuery || u.RawQuery != "" || u.RawPath != "" {
			return fmt.Errorf("e2e example %q must not contain query parameters or escaped paths", id)
		}
		slug, ok := strings.CutPrefix(u.Path, api.E2EIntakePrefix)
		if !ok || !ids.ValidSlug(slug) {
			return fmt.Errorf("e2e example %q path must be %s<valid-slug>", id, api.E2EIntakePrefix)
		}
		if _, ok, err := e2e.KeyFromLink(raw); err != nil || !ok {
			if err != nil {
				return fmt.Errorf("e2e example %q fragment: %w", id, err)
			}
			return fmt.Errorf("e2e example %q must include a #k=<key> fragment", id)
		}
		return nil
	}

	if u.Scheme != c.ContentURL.Scheme {
		return fmt.Errorf("url scheme must match REDROP_CONTENT_URL (%s)", c.ContentURL.Scheme)
	}
	if u.Port() != c.ContentURL.Port() {
		return fmt.Errorf("url port must match REDROP_CONTENT_URL")
	}
	host := strings.ToLower(u.Hostname())
	suffix := "." + c.ContentURL.Hostname()
	slug, ok := strings.CutSuffix(host, suffix)
	if !ok || !ids.ValidSlug(slug) {
		return fmt.Errorf("url host must be <valid-slug>.%s", c.ContentURL.Hostname())
	}
	if strings.ToLower(u.Host) != slug+"."+c.ContentURL.Host {
		return fmt.Errorf("url host must be %s.%s", slug, c.ContentURL.Host)
	}
	if u.ForceQuery || u.RawQuery != "" || u.RawPath != "" {
		return fmt.Errorf("url must not contain query parameters or escaped paths")
	}
	if u.Path != "" {
		if !strings.HasPrefix(u.Path, "/") || strings.Contains(u.Path, "//") || strings.Contains(u.Path, "\\") {
			return fmt.Errorf("url path %q is not a clean path", u.Path)
		}
		cleaned := path.Clean(u.Path)
		if cleaned != u.Path && cleaned+"/" != u.Path {
			return fmt.Errorf("url path %q must not contain dot segments", u.Path)
		}
	}
	return nil
}
