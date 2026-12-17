package headers

import (
	"net/http"
	"testing"
)

func TestSetHSTSOnlyOnHTTPS(t *testing.T) {
	h := http.Header{}
	SetHSTS(h, "http")
	if h.Get(StrictTransportSecurity) != "" {
		t.Error("HSTS on http")
	}
	SetHSTS(h, "https")
	if h.Get(StrictTransportSecurity) != HSTS {
		t.Error("no HSTS on https")
	}
}
