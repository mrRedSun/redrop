package app

import (
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"

	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/pkg/api"
	"github.com/mrRedSun/redrop/pkg/client"
	"golang.org/x/net/html"
)

// The player enhances redrop's file page, never the uploaded bytes. Native
// media controls must remain usable when the viewer script cannot run.
func TestFileMediaViewer(t *testing.T) {
	h := newHarness(t)
	c := client.New(h.srv.URL, h.setupAdmin())
	for _, tc := range []struct {
		name, stored, media, tag string
	}{
		{"portrait.mp4", "\x00\x00\x00\x18ftypmp42\x00\xff\x80video bytes\n", "video", "video"},
		{"track.mp3", "ID3\x00\xff\x80audio bytes\n", "audio", "audio"},
		{"picture.png", "\x89PNG\r\n\x1a\n\x00\xffimage bytes\n", "image", "img"},
		{"notes.txt", "plain text <script>not executable</script>\n", "", ""},
		{"document.pdf", "%PDF-1.7\n\x00\xffdocument bytes\n", "", ""},
	} {
		for _, info := range []bool{true, false} {
			setting := "info-off"
			if info {
				setting = "info-on"
			}
			t.Run(tc.name+"/"+setting, func(t *testing.T) {
				a := shareFile(t, c, tc.name, tc.stored, client.PublishOptions{InfoButton: &info})
				if a.Kind != api.KindFile {
					t.Fatalf("artifact kind = %q, want file", a.Kind)
				}
				r, b := h.page(http.MethodGet, a.URL, "/", nav)
				expectStatus(t, r, http.StatusOK, "file viewer")
				doc, err := html.Parse(strings.NewReader(b))
				if err != nil {
					t.Fatal(err)
				}

				t.Run("template", func(t *testing.T) {
					assertFileViewerAssets(t, doc, fixtureEntry(t, ui.FileEntry))
					main := fileViewerElements(doc, func(n *html.Node) bool { return n.Data == "main" })
					if len(main) != 1 {
						t.Fatalf("file viewer main elements = %d, want 1", len(main))
					}
					if _, present := fileViewerAttr(main[0], "data-file-viewer"); !present {
						t.Error("file viewer main lacks data-file-viewer")
					}
					classes, _ := fileViewerAttr(main[0], "class")
					for _, class := range []string{"card", "wide"} {
						if !slices.Contains(strings.Fields(classes), class) {
							t.Errorf("file viewer main lacks class %q", class)
						}
					}
					metadata := fileViewerElements(main[0], func(n *html.Node) bool {
						id, _ := fileViewerAttr(n, "id")
						return n.Data == "span" && id == "rd-media-info"
					})
					if len(metadata) != 1 {
						t.Errorf("media info spans = %d, want 1", len(metadata))
					} else {
						classes, _ := fileViewerAttr(metadata[0].Parent, "class")
						if !slices.Contains(strings.Fields(classes), "meta") {
							t.Error("media info span is not in the metadata line")
						}
					}
					panels := fileViewerElements(doc, func(n *html.Node) bool {
						id, _ := fileViewerAttr(n, "id")
						return id == "rd-info"
					})
					if (len(panels) == 1) != info || len(panels) > 1 {
						t.Errorf("info panels = %d with info enabled = %v", len(panels), info)
					}
					previews := fileViewerElements(main[0], func(n *html.Node) bool {
						_, present := fileViewerAttr(n, "data-media")
						return present
					})
					if tc.media == "" {
						if len(previews) != 0 {
							t.Error("non-media file has a media preview hook")
						}
						return
					}
					if len(previews) != 1 {
						t.Fatalf("media previews = %d, want 1", len(previews))
					}
					if got, _ := fileViewerAttr(previews[0], "data-media"); got != tc.media {
						t.Errorf("data-media = %q, want %q", got, tc.media)
					}
					media := fileViewerElements(previews[0], func(n *html.Node) bool { return n.Data == tc.tag })
					if len(media) != 1 {
						t.Fatalf("%s elements in preview = %d, want 1", tc.tag, len(media))
					}
					if src, _ := fileViewerAttr(media[0], "src"); src != "/"+url.PathEscape(tc.name) {
						t.Errorf("media source = %q, want the raw file path", src)
					}
					if tc.media == "image" {
						if alt, _ := fileViewerAttr(media[0], "alt"); alt != tc.name {
							t.Errorf("image alt = %q, want %q", alt, tc.name)
						}
						return
					}
					if _, controls := fileViewerAttr(media[0], "controls"); !controls {
						t.Error("server-rendered media lacks native fallback controls")
					}
					if preload, _ := fileViewerAttr(media[0], "preload"); preload != "metadata" {
						t.Errorf("media preload = %q, want metadata", preload)
					}
					if tc.media == "video" {
						if _, inline := fileViewerAttr(media[0], "playsinline"); !inline {
							t.Error("video lacks playsinline")
						}
					}
				})

				t.Run("policy", func(t *testing.T) {
					assertFileViewerPolicy(t, r.Header.Get("Content-Security-Policy"), strings.TrimSuffix(a.URL, "/"), fixtureEntry(t, ui.FileEntry))
				})
				t.Run("raw-bytes", func(t *testing.T) {
					var etag string
					for _, path := range []string{"/" + url.PathEscape(tc.name), "/" + url.PathEscape(tc.name) + "?download"} {
						for _, headers := range []map[string]string{nav, {"Sec-Fetch-Dest": tc.media}, noMeta} {
							raw, got := h.page(http.MethodGet, a.URL, path, headers)
							expectStatus(t, raw, http.StatusOK, "raw file")
							if got != tc.stored {
								t.Errorf("%s with headers %v: bytes = %q, want %q", path, headers, got, tc.stored)
							}
							if current := raw.Header.Get("ETag"); current == "" || etag != "" && current != etag {
								t.Errorf("raw ETag = %q, want a consistent nonempty blob ETag %q", current, etag)
							} else {
								etag = current
							}
							if strings.HasSuffix(path, "?download") && !strings.HasPrefix(raw.Header.Get("Content-Disposition"), "attachment;") {
								t.Errorf("download Content-Disposition = %q", raw.Header.Get("Content-Disposition"))
							}
						}
					}
				})
			})
		}
	}
}

func fileViewerAttr(n *html.Node, key string) (string, bool) {
	for _, attr := range n.Attr {
		if attr.Key == key {
			return attr.Val, true
		}
	}
	return "", false
}

func fileViewerElements(root *html.Node, match func(*html.Node) bool) []*html.Node {
	var found []*html.Node
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		if n.Type == html.ElementNode && match(n) {
			found = append(found, n)
		}
		for child := n.FirstChild; child != nil; child = child.NextSibling {
			walk(child)
		}
	}
	walk(root)
	return found
}

// assertFileViewerAssets checks that the file page loads exactly the file
// entry, as one external module script, plus viewer.css and the entry's
// stylesheets.
func assertFileViewerAssets(t *testing.T, doc *html.Node, entry ui.Entry) {
	t.Helper()
	scripts := fileViewerElements(doc, func(n *html.Node) bool { return n.Data == "script" })
	if len(scripts) != 1 {
		t.Errorf("script elements = %d, want only the file entry once", len(scripts))
	}
	for _, script := range scripts {
		if src, _ := fileViewerAttr(script, "src"); src != entry.Script {
			t.Errorf("script source = %q, want %s", src, entry.Script)
		}
		if kind, _ := fileViewerAttr(script, "type"); kind != "module" {
			t.Error("file entry is not a module script")
		}
		if script.FirstChild != nil {
			t.Error("file viewer has inline script content")
		}
	}
	styles := fileViewerElements(doc, func(n *html.Node) bool {
		rel, _ := fileViewerAttr(n, "rel")
		return n.Data == "link" && slices.Contains(strings.Fields(rel), "stylesheet")
	})
	want := append([]string{"/__redrop/viewer.css"}, entry.CSS...)
	var got []string
	for _, style := range styles {
		href, _ := fileViewerAttr(style, "href")
		got = append(got, href)
	}
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Errorf("stylesheets = %v, want %v", got, want)
	}
	for _, element := range fileViewerElements(doc, func(*html.Node) bool { return true }) {
		for _, attr := range element.Attr {
			if strings.HasPrefix(attr.Key, "on") {
				t.Errorf("file viewer has inline event handler %s on %s", attr.Key, element.Data)
			}
		}
	}
}

func assertFileViewerPolicy(t *testing.T, policy, origin string, entry ui.Entry) {
	t.Helper()
	directives := make(map[string][]string)
	for directive := range strings.SplitSeq(policy, ";") {
		fields := strings.Fields(directive)
		if len(fields) == 0 {
			continue
		}
		if _, duplicate := directives[fields[0]]; duplicate {
			t.Errorf("duplicate CSP directive %q", fields[0])
		}
		directives[fields[0]] = fields[1:]
	}
	for name, want := range map[string][]string{
		"default-src": {"'none'"},
		"script-src":  strings.Fields(cspSources(origin, entry.Scripts)),
		"style-src":   append([]string{"'unsafe-inline'", origin + "/__redrop/viewer.css"}, strings.Fields(cspSources(origin, entry.Styles))...),
		"img-src":     {"'self'"},
		"media-src":   {"'self'"},
		"base-uri":    {"'none'"},
	} {
		got := slices.Clone(directives[name])
		slices.Sort(got)
		slices.Sort(want)
		if !slices.Equal(got, want) {
			t.Errorf("CSP %s = %v, want %v; policy = %q", name, got, want, policy)
		}
	}
	// More-specific directives must not bypass the path-pinned policy.
	for name, sources := range directives {
		if !strings.HasPrefix(name, "script-src-") && !strings.HasPrefix(name, "style-src-") {
			continue
		}
		for _, source := range sources {
			if source == "'none'" {
				continue
			}
			if strings.HasPrefix(name, "script-src-") && slices.Contains(entry.Scripts, strings.TrimPrefix(source, origin)) {
				continue
			}
			if strings.HasPrefix(name, "style-src-") && (source == "'unsafe-inline'" || source == origin+"/__redrop/viewer.css") {
				continue
			}
			t.Errorf("CSP %s allows unexpected source %q", name, source)
		}
	}
	if strings.Contains(policy, "'unsafe-eval'") || strings.Contains(policy, "'wasm-unsafe-eval'") {
		t.Errorf("file viewer allows eval: %q", policy)
	}
}
