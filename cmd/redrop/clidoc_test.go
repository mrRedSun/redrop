package main

import (
	"flag"
	"os"
	"path/filepath"
	"testing"
)

var updateCLIDoc = flag.Bool("update-cli-doc", false, "rewrite docs/CLI.md from guide.md")

// cliDocPath is docs/CLI.md, relative to this package.
var cliDocPath = filepath.Join("..", "..", "docs", "CLI.md")

const cliDocBanner = "<!-- Code generated from cmd/redrop/guide.md; DO NOT EDIT. -->\n" +
	"<!-- Edit cmd/redrop/guide.md, then run: go generate ./cmd/redrop -->\n\n"

// cliDocLinks follows the guide in docs/CLI.md. The guide is also printed in
// a terminal and installed with the agent skill, where links into the
// repository would not resolve, so they live only here.
const cliDocLinks = `
## Further reading

- [Install the server](../README.md#install-with-docker-compose)
- [Operations settings](OPERATIONS.md#configure), including tunnel and review limits
- [Media viewer](MEDIA-VIEWER.md): file preview controls and format limits
- Design: [directory uploads](DESIGN.md#directory-uploads),
  [code browser](DESIGN.md#code-browser),
  [viewer feedback](DESIGN.md#viewer-feedback),
  [review guides](DESIGN.md#review-guides),
  [end-to-end encrypted links](DESIGN.md#end-to-end-encrypted-links),
  [live reload](DESIGN.md#live-reload),
  [tunnels](DESIGN.md#tunnels)
`

// cliDoc is docs/CLI.md: the guide, unchanged, between a banner and links.
func cliDoc() string {
	return cliDocBanner + guide + cliDocLinks
}

// docs/CLI.md is generated from guide.md, so the published reference, its
// exit codes included, never drifts from what `redrop guide` prints.
func TestCLIDocIsGenerated(t *testing.T) {
	want := cliDoc()
	if *updateCLIDoc {
		if err := os.WriteFile(cliDocPath, []byte(want), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	got, err := os.ReadFile(cliDocPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != want {
		t.Fatal("docs/CLI.md is out of date with cmd/redrop/guide.md; run: go generate ./cmd/redrop")
	}
}
