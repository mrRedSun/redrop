package main

import (
	"path/filepath"
	"testing"

	"github.com/mrRedSun/redrop/internal/client"
	"github.com/mrRedSun/redrop/pkg/api"
)

const testServer = "https://redrop.example.com"

func newTestKey(t *testing.T) client.E2EKey {
	t.Helper()
	k, err := client.NewE2EKey()
	if err != nil {
		t.Fatal(err)
	}
	return k
}

func TestPrintedLinkCarriesTheStoredKey(t *testing.T) {
	o := &rootOpts{config: filepath.Join(t.TempDir(), "config.json"), server: testServer}
	k := newTestKey(t)
	a := &api.Artifact{ID: "aaaaaaaaaaaaaaaa", URL: "https://amber-otter-quilt-river.usercontent.example/", E2E: true,
		E2ELink: "https://redrop.example.com/e/amber-otter-quilt-river"}
	if got := o.withKeyLink(a); got.URL != a.URL {
		t.Fatalf("no stored key, link %s", got.URL)
	}
	if err := o.keys().Save(testServer, a.ID, k); err != nil {
		t.Fatal(err)
	}
	if got := o.withKeyLink(a); got.URL != "https://redrop.example.com/e/amber-otter-quilt-river#k="+k.String() {
		t.Fatalf("link with key %s", got.URL)
	}
	plain := &api.Artifact{ID: a.ID, URL: a.URL}
	if o.withKeyLink(plain).URL != a.URL {
		t.Fatal("a plaintext artifact's link changed")
	}
}
