package markdown

import (
	"encoding/json"
	"net/url"
	"os"
	"slices"
	"strings"
	"testing"

	"golang.org/x/net/html"
)

// corpus is the share frontend's language-neutral malicious-input corpus
// (web/packages/render-workers/src/markdown/testdata/malicious-inputs.json). The browser preview
// checks its exact link and image expectations; the CLI renderer, which
// resolves local URLs for a portable page instead of the code browser,
// shares its policy: nothing executable, no event or style attributes, no
// external images, and no external link the preview would not also allow.
type corpus struct {
	FormatVersion int `json:"formatVersion"`
	Cases         []struct {
		Name         string   `json:"name"`
		Stage        string   `json:"stage"`
		Input        string   `json:"input"`
		TextIncludes string   `json:"textIncludes"`
		Links        []string `json:"links"`
		Images       []string `json:"images"`
	} `json:"cases"`
}

func TestSharedMaliciousCorpus(t *testing.T) {
	raw, err := os.ReadFile("../../web/packages/render-workers/src/markdown/testdata/malicious-inputs.json")
	if err != nil {
		t.Fatal(err)
	}
	var c corpus
	if err := json.Unmarshal(raw, &c); err != nil || c.FormatVersion != 1 || len(c.Cases) < 40 {
		t.Fatalf("corpus: %v, version %d, %d cases", err, c.FormatVersion, len(c.Cases))
	}
	for _, tc := range c.Cases {
		t.Run(tc.Name, func(t *testing.T) {
			// Worker-stage inputs are hostile HTML; as Markdown source they
			// must be just as inert.
			root := parseDoc(t, renderDoc(t, tc.Input))
			var main *html.Node
			walk(root, func(n *html.Node) {
				if n.Data == "main" {
					main = n
				}
			})
			if main == nil {
				t.Fatal("missing document body")
			}
			allowed := map[string]bool{}
			for _, link := range tc.Links {
				if u, err := url.Parse(link); err == nil && u.Scheme != "" {
					allowed[link] = true
				}
			}
			walk(main, func(n *html.Node) {
				if n.Type != html.ElementNode {
					return
				}
				if slices.Contains([]string{"script", "style", "iframe", "frame", "object", "embed", "svg", "math", "base", "link", "meta", "form", "template"}, n.Data) {
					t.Errorf("active element %s survived", n.Data)
				}
				for _, a := range n.Attr {
					if strings.HasPrefix(a.Key, "on") || a.Key == "style" || a.Key == "srcdoc" || a.Key == "formaction" {
						t.Errorf("active attribute %s survived", a.Key)
					}
					if a.Key != "href" && a.Key != "src" {
						continue
					}
					assertSafeURL(t, n, a)
					u, _ := url.Parse(a.Val)
					switch {
					case u.Scheme == "" || strings.HasPrefix(a.Val, "#"):
					case n.Data == "img":
						t.Errorf("external image %q survived", a.Val)
					case !allowed[a.Val]:
						t.Errorf("external link %q is not one the preview allows %v", a.Val, tc.Links)
					}
				}
			})
			// The CLI drops a rejected image with its alt text, where the
			// preview keeps the alt text; that expectation is preview-only.
			if tc.Stage == "markdown" && tc.TextIncludes != "" && !strings.Contains(tc.Input, "![") && !strings.Contains(nodeText(main), tc.TextIncludes) {
				t.Errorf("visible text lacks %q", tc.TextIncludes)
			}
		})
	}
}
