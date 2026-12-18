package main

import (
	"fmt"
	"os"
	"strings"

	"github.com/mrRedSun/redrop/internal/cliconfig"
	"github.com/mrRedSun/redrop/internal/client"
	"github.com/mrRedSun/redrop/pkg/api"
)

// End-to-end encrypted links on the command line (DESIGN.md "End-to-end
// encrypted links"): --e2e on share, update and watch, and full links (with
// #k=) wherever the CLI prints an artifact. The key store itself is
// internal/cliconfig.

const e2eFlagHelp = "end-to-end encrypt: the key goes in the link after #k= and never reaches the server (see redrop guide)"

// e2eVersionFlagHelp is --e2e on update and watch, which encrypt an
// encrypted artifact's versions whether or not it is given.
const e2eVersionFlagHelp = "insist that the artifact is end-to-end encrypted (its new versions are encrypted either way)"

// withoutFragment cuts an ID or link at "#": a #k= key stays on this
// machine and never goes into an API path.
func withoutFragment(arg string) string {
	before, _, _ := strings.Cut(arg, "#")
	return before
}

// linkFromStdin reads ID|URL from stdin when the argument is "-".
func linkFromStdin(arg string) (string, error) {
	link, err := cliconfig.LinkFromStdin(os.Stdin, arg)
	return link, mapErr(err)
}

// withKeyLink returns a for printing: an end-to-end artifact's url is its
// full link when this machine has the key. Other artifacts are unchanged.
func (o *rootOpts) withKeyLink(a *api.Artifact) *api.Artifact {
	if !a.E2E || o.server == "" {
		return a
	}
	key, ok, err := o.keys().Stored(o.server, a.ID)
	if err != nil || !ok {
		return a
	}
	out := *a
	if a.E2ELink == "" {
		return a
	}
	out.URL = client.E2ELink(a.E2ELink, key)
	return &out
}

func e2eNotice(path string) {
	fmt.Fprintf(os.Stderr, "redrop: end-to-end encrypted: the key is the part of the link after #k=; the server never had it.\n"+
		"redrop: anyone with the full link can read this artifact. A lost key can't be recovered; this machine keeps a copy in %s.\n", path)
}
