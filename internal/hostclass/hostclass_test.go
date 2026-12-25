package hostclass

import "testing"

func TestClassify(t *testing.T) {
	c := New("Content.Test")
	for _, tc := range []struct {
		raw    string
		kind   Kind
		label  string
		dot    bool
		origin string // on https
	}{
		{"content.test", ContentApex, "", false, "https://content.test"},
		{"CONTENT.TEST", ContentApex, "", false, "https://content.test"},
		{"content.test:8443", ContentApex, "", false, "https://content.test:8443"},
		{"content.test.", ContentApex, "", true, ""},
		{"content.test.:8443", ContentApex, "", true, ""},
		{"amber-otter-quilt-river.content.test", Artifact, "amber-otter-quilt-river", false, "https://amber-otter-quilt-river.content.test"},
		{"Amber-Otter-Quilt-River.Content.Test:443", Artifact, "amber-otter-quilt-river", false, "https://amber-otter-quilt-river.content.test:443"},
		{"x.content.test.", Artifact, "x", true, ""},
		{"not_a_slug.content.test", Artifact, "not_a_slug", false, "https://not_a_slug.content.test"},
		{"a.b.content.test", Invalid, "", false, ""},
		{".content.test", Invalid, "", false, ""},
		{"..content.test", Invalid, "", false, ""},
		{"app.test", App, "", false, ""},
		{"evilcontent.test", App, "", false, ""},
		{"content.test.evil", App, "", false, ""},
		{"content.testx", App, "", false, ""},
		{"", App, "", false, ""},
		{"127.0.0.1:8080", App, "", false, ""},
		{"[::1]:80", App, "", false, ""},
	} {
		h := c.Classify(tc.raw)
		if h.Kind != tc.kind || h.Label != tc.label || h.TrailingDot != tc.dot {
			t.Errorf("Classify(%q) = %v %q dot=%v, want %v %q dot=%v", tc.raw, h.Kind, h.Label, h.TrailingDot, tc.kind, tc.label, tc.dot)
		}
		if got := h.Origin("https"); got != tc.origin {
			t.Errorf("Classify(%q).Origin = %q, want %q", tc.raw, got, tc.origin)
		}
		if h.Content() != (tc.kind != App) {
			t.Errorf("Classify(%q).Content() = %v", tc.raw, h.Content())
		}
	}
	if New("").Classify("content.test").Kind != App {
		t.Error("an empty content domain classified a host as content")
	}
}

func TestNormalize(t *testing.T) {
	for raw, want := range map[string]string{
		"Example.COM":      "example.com",
		"example.com:80":   "example.com",
		"example.com.":     "example.com",
		"example.com.:443": "example.com",
		"[::1]:80":         "::1",
	} {
		if got, _ := Normalize(raw); got != want {
			t.Errorf("Normalize(%q) = %q, want %q", raw, got, want)
		}
	}
}

func TestKindStringNamesNoHost(t *testing.T) {
	for k, want := range map[Kind]string{App: "app", ContentApex: "apex", Artifact: "artifact", Invalid: "invalid"} {
		if k.String() != want {
			t.Errorf("%d.String() = %q, want %q", k, k.String(), want)
		}
	}
}
