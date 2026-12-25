// Package hostclass decides what a request's Host header names: the app
// origin, the content apex, one artifact host, or a host under the content
// domain that redrop never serves. It is the one place that normalizes a
// Host header, so routing, content serving and logging always agree.
package hostclass

import (
	"net"
	"strings"
)

// Kind is the class of a host.
type Kind int

const (
	// App is every host outside the content domain: the app origin.
	App Kind = iota
	// ContentApex is the content domain itself.
	ContentApex
	// Artifact is exactly one label under the content domain. The label is
	// not checked against slug syntax.
	Artifact
	// Invalid is a host under the content domain that is neither the apex
	// nor one label: nested subdomains and empty labels. The content
	// transport answers it with the uniform miss.
	Invalid
)

// String names the class for logs: it never carries the host itself.
func (k Kind) String() string {
	switch k {
	case App:
		return "app"
	case ContentApex:
		return "apex"
	case Artifact:
		return "artifact"
	}
	return "invalid"
}

// Host is a classified Host header.
type Host struct {
	Kind  Kind
	Label string // the artifact host's label (Artifact only)
	// TrailingDot: the header named the host as an absolute name
	// ("x.content.test."). Browsers serialize such an origin with the dot,
	// which no redrop page lists, so it has no Origin.
	TrailingDot bool
	raw         string // the header, lower-cased
}

// Content reports whether the host belongs to the content domain.
func (h Host) Content() bool { return h.Kind != App }

// Origin is the origin a browser serializes for this host on scheme: the
// content apex or an artifact host as requested (lower-cased, port kept),
// or "" for any other host and for absolute names.
func (h Host) Origin(scheme string) string {
	if (h.Kind != ContentApex && h.Kind != Artifact) || h.TrailingDot {
		return ""
	}
	return scheme + "://" + h.raw
}

// Normalize is the canonical form of a Host header: lower-cased, without
// its port, and without one trailing dot. It reports whether there was a
// trailing dot.
func Normalize(raw string) (host string, trailingDot bool) {
	host = strings.ToLower(raw)
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	host, trailingDot = strings.CutSuffix(host, ".")
	return host, trailingDot
}

// Classifier classifies hosts against one content domain.
type Classifier struct {
	content string // the content domain's host name, lower-cased
}

// New returns a classifier for the content domain's host name (no port).
func New(contentHost string) Classifier {
	h, _ := Normalize(contentHost)
	return Classifier{content: h}
}

// Classify classifies a raw Host header.
func (c Classifier) Classify(raw string) Host {
	host, dot := Normalize(raw)
	out := Host{TrailingDot: dot, raw: strings.ToLower(raw)}
	switch {
	case c.content == "":
		out.Kind = App
	case host == c.content:
		out.Kind = ContentApex
	default:
		label, under := strings.CutSuffix(host, "."+c.content)
		switch {
		case !under:
			out.Kind = App
		case label == "" || strings.Contains(label, "."):
			out.Kind = Invalid
		default:
			out.Kind, out.Label = Artifact, label
		}
	}
	return out
}
