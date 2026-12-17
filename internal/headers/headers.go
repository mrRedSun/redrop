// Package headers names the security response headers redrop sets on its
// origins and their shared values, so the app origin, the content domain and
// the tunnel proxy cannot drift apart. Content-Security-Policy profiles stay
// with their transports (internal/content/csp.go, internal/httpapi).
package headers

import "net/http"

// Header names.
const (
	PermissionsPolicy         = "Permissions-Policy"
	StrictTransportSecurity   = "Strict-Transport-Security"
	ContentTypeOptions        = "X-Content-Type-Options"
	ReferrerPolicy            = "Referrer-Policy"
	RobotsTag                 = "X-Robots-Tag"
	CrossOriginResourcePolicy = "Cross-Origin-Resource-Policy"
	CrossOriginOpenerPolicy   = "Cross-Origin-Opener-Policy"
	FrameOptions              = "X-Frame-Options"
	ContentSecurityPolicy     = "Content-Security-Policy"
	CacheControl              = "Cache-Control"
	ClearSiteData             = "Clear-Site-Data"
)

// Shared values.
const (
	// DenyDevices switches off the powerful features neither the dashboard
	// nor stored artifacts may use.
	DenyDevices = "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
	// HSTS is sent on HTTPS origins only.
	HSTS    = "max-age=31536000"
	NoSniff = "nosniff"
	// RobotsApp keeps the dashboard out of search engines.
	RobotsApp = "noindex, nofollow"
	// RobotsContent keeps every content response out of search engines and
	// their previews.
	RobotsContent = "noindex, nofollow, noarchive, nosnippet, noimageindex"
	// ReferrerApp and ReferrerContent: an artifact link never leaks in a
	// Referer; the dashboard tells only itself.
	ReferrerApp     = "same-origin"
	ReferrerContent = "no-referrer"
	// CacheContent keeps every content response out of shared caches:
	// revocation, expiry and view limits must apply at once.
	CacheContent = "private, no-cache"
)

// ContentForced are the headers the content handler sets on every content
// response that no artifact or tunnelled app may replace.
var ContentForced = []string{RobotsTag, ReferrerPolicy, ContentTypeOptions, StrictTransportSecurity}

// SetHSTS sets Strict-Transport-Security when the origin's scheme is https.
func SetHSTS(h http.Header, scheme string) {
	if scheme == "https" {
		h.Set(StrictTransportSecurity, HSTS)
	}
}
