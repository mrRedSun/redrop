package sharing

import (
	"net/url"
	"strings"
	"testing"
)

func TestPreviewPathRoundTrip(t *testing.T) {
	for _, tt := range []struct{ path, escaped string }{
		{"", ""},
		{"docs/", "docs/"},
		{"docs/a b.go", "docs/a%20b.go"},
		{"docs/日本語😀.txt", "docs/%E6%97%A5%E6%9C%AC%E8%AA%9E%F0%9F%98%80.txt"},
		{"a?#.txt", "a%3F%23.txt"},
		{"100%.txt", "100%25.txt"},
		{"foo:bar/@x+y.txt", "foo:bar/@x+y.txt"},
		{"nested/__redrop/file", "nested/__redrop/file"},
		{"__redropish/file", "__redropish/file"},
		{strings.Repeat("a", 1024), strings.Repeat("a", 1024)},
	} {
		for _, route := range []PreviewRoute{BrowseRoute, SourceRoute} {
			if route == SourceRoute && (tt.path == "" || strings.HasSuffix(tt.path, "/")) {
				continue
			}
			got, err := BuildPreviewPath(route, tt.path)
			want := "/__redrop/" + string(route) + "/" + tt.escaped
			if err != nil || got != want {
				t.Fatalf("Build(%q,%q)=%q,%v want=%q", route, tt.path, got, err, want)
			}
			kind, decoded, err := ParsePreviewPath(got)
			if err != nil || kind != route || decoded != tt.path {
				t.Fatalf("Parse(%q)=%q,%q,%v", got, kind, decoded, err)
			}
			u, err := url.Parse(got)
			if err != nil || u.Host != "" || u.Scheme != "" || u.RawQuery != "" || u.Fragment != "" || !strings.HasPrefix(u.Path, "/__redrop/"+string(route)+"/") {
				t.Fatalf("unsafe URL built: %q", got)
			}
		}
	}
}

func TestPreviewPathRejectsHostileInput(t *testing.T) {
	for _, input := range []string{
		"/", "//other.example/x", "/\\other.example", "\\other.example", "/absolute", "a\\b",
		".", "..", "./x", "x/../y", "x/./y", "x//y", "x//", "__redrop", "__redrop/", "__redrop/source/a",
		"a\x00b", "a\nb", "a\rb", "a\tb", "a\x7fb", "a\x85b", "a\xff", strings.Repeat("a", 1025),
		"a\u2028b", "a\u2029b", "a/\u2028",
		"%2fother", "%5cother", "%2e%2e/x", "%5f%5fredrop/x", "%252f", "a/%41",
	} {
		if got, err := BuildPreviewPath(BrowseRoute, input); err == nil {
			t.Errorf("built hostile path %q => %q", input, got)
		}
	}
	for _, input := range []string{
		"", "/", "//other.example/__redrop/browse/a", "https://other.example/__redrop/browse/a",
		"/__redrop/browse", "/__redrop/source", "/__redrop/assets/a", "/__redrop/v/2/a",
		"/%5f%5fredrop/browse/a", "/__redrop/%62rowse/a", "/__redrop/browse//other.example/x",
		"/__redrop/browse/../x", "/__redrop/browse/./x", "/__redrop/browse/%2e%2e/x", "/__redrop/browse/.%2E/x",
		"/__redrop/browse/a%2fb", "/__redrop/browse/a%2Fb", "/__redrop/browse/a%5cb", "/__redrop/browse/a%5Cb",
		"/__redrop/browse/%252fother.example", "/__redrop/browse/%255cother.example", "/__redrop/browse/%252e%252e/x",
		"/__redrop/browse/%5f%5fredrop/open", "/__redrop/browse/%255f%255fredrop/open",
		"/__redrop/browse/a//b", "/__redrop/browse/a\\b", "/__redrop/browse/a%00b", "/__redrop/browse/%ff",
		"/__redrop/browse/a?query", "/__redrop/browse/a#fragment", "/__redrop/browse/%", "/__redrop/browse/%0", "/__redrop/browse/%GG",
		"/__redrop/browse/a%E2%80%A8b", "/__redrop/browse/a%C2%85b", "/__redrop/browse/a%09b", "/__redrop/browse/a%7Fb",
		"/__redrop/source/", "/__redrop/source/dir/", "/__redrop/source/%2f", "/__redrop/browse/" + strings.Repeat("a", 1025),
	} {
		if route, path, err := ParsePreviewPath(input); err == nil {
			t.Errorf("parsed hostile path %q => %q,%q", input, route, path)
		}
	}
	if _, err := BuildPreviewPath(PreviewRoute("../open"), "a"); err == nil {
		t.Fatal("accepted unknown route")
	}
}

func FuzzPreviewPaths(f *testing.F) {
	for _, seed := range []string{"docs/a b.go", "", "a%2fb", "//other.example", "日本語/😀", "x/../a", "100%.txt", "a?#"} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, input string) {
		for _, route := range []PreviewRoute{BrowseRoute, SourceRoute} {
			built, err := BuildPreviewPath(route, input)
			if err != nil {
				continue
			}
			kind, decoded, err := ParsePreviewPath(built)
			if err != nil || kind != route || decoded != input {
				t.Fatalf("roundtrip %q => %q => %q %q %v", input, built, kind, decoded, err)
			}
			u, err := url.Parse(built)
			if err != nil || u.IsAbs() || u.Host != "" || u.RawQuery != "" || u.Fragment != "" || strings.HasPrefix(u.Path, "//") {
				t.Fatalf("unsafe built path %q", built)
			}
		}
		kind, decoded, err := ParsePreviewPath(input)
		if err != nil {
			return
		}
		built, err := BuildPreviewPath(kind, decoded)
		if err != nil {
			t.Fatalf("parsed path cannot be rebuilt: %q", input)
		}
		kind2, decoded2, err := ParsePreviewPath(built)
		if err != nil || kind2 != kind || decoded2 != decoded {
			t.Fatalf("unstable parsed path %q", input)
		}
	})
}
