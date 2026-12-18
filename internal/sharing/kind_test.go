package sharing

import (
	"context"
	"net/url"
	"testing"

	"github.com/mrRedSun/redrop/internal/config"
	"github.com/mrRedSun/redrop/internal/domain"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/pkg/api"
)

// kindCases are one artifact of each class, as the store holds them.
var kindCases = []struct {
	kind ArtifactKind
	name string
	a    store.Artifact
}{
	{ArtifactPlain, "plain", store.Artifact{ID: "p", Slug: "plain-slug", Class: domain.ClassPlain, Kind: api.KindHTML, CurrentVersion: 1}},
	{ArtifactE2E, "e2e", store.Artifact{ID: "e", Slug: "e2e-slug", Class: domain.ClassE2E, Kind: api.KindBundle, E2E: true, CurrentE2E: true, CurrentVersion: 1}},
	{ArtifactReview, "review", store.Artifact{ID: "r", Slug: "review-slug", Class: domain.ClassReview, Kind: api.KindReview, CurrentVersion: 1}},
	{ArtifactTunnel, "tunnel", store.Artifact{ID: "t", Slug: "tunnel-slug", Class: domain.ClassTunnel, Kind: api.KindTunnel, CurrentVersion: 1}},
}

func TestKindOf(t *testing.T) {
	for _, c := range kindCases {
		if got := KindOf(&c.a); got != c.kind || got.String() != c.name {
			t.Errorf("%s: KindOf = %v (%s)", c.name, got, got)
		}
	}
}

// The rules each class answers, in one table: a change to one class must
// change this table.
func TestArtifactKindRules(t *testing.T) {
	type rules struct{ versions, encrypted, plaintext, paths, review, live, feedback bool }
	want := map[ArtifactKind]rules{
		ArtifactPlain:  {versions: true, plaintext: true, paths: true, feedback: true},
		ArtifactE2E:    {versions: true, encrypted: true, feedback: true},
		ArtifactReview: {versions: true, plaintext: true, review: true},
		ArtifactTunnel: {live: true, feedback: true},
	}
	for k, w := range want {
		got := rules{k.HasVersions(), k.Encrypted(), k.PlaintextFiles(), k.ServesPaths(), k.ReviewPage(), k.LiveApp(), k.TakesFeedback()}
		if got != w {
			t.Errorf("%s: rules %+v, want %+v", k, got, w)
		}
	}
}

func TestArtifactKindCheckPatch(t *testing.T) {
	on, views := true, 3
	title := "renamed"
	patches := map[string]Patch{
		"title":    {Title: &title},
		"spa":      {SPA: &on},
		"feedback": {Feedback: &on},
		"browse":   {BrowseFiles: &on},
		"maxViews": {MaxViews: &views},
		"old":      {OldVersions: &on},
	}
	// The patches each class refuses; every other one is accepted.
	refused := map[ArtifactKind][]string{
		ArtifactPlain:  nil,
		ArtifactE2E:    {"spa"},
		ArtifactReview: {"spa", "feedback", "browse"},
		ArtifactTunnel: {"spa", "browse", "maxViews", "old"},
	}
	for k, names := range refused {
		for name, p := range patches {
			want := false
			for _, n := range names {
				want = want || n == name
			}
			if err := k.CheckPatch(p); (err != nil) != want {
				t.Errorf("%s %s: refused %v (%v), want refused %v", k, name, err != nil, err, want)
			}
		}
	}
}

// Serving and the owner's view follow the class: the presentation mode,
// whether paths and file names are open, comments, and the links shown.
func TestArtifactKindServingAndViews(t *testing.T) {
	public, _ := url.Parse("https://redrop.example.com")
	content, _ := url.Parse("https://usercontent.example")
	s := &Service{&core{cfg: &config.Config{PublicURL: public, ContentURL: content, InfoButtonDefault: true}, tunnels: &tunnelLink{reg: noTunnels{}}}}
	mode := map[ArtifactKind]Mode{ArtifactPlain: ModeFramed, ArtifactE2E: ModeEncrypted, ArtifactReview: ModeReview, ArtifactTunnel: ModeFramed}
	for _, c := range kindCases {
		a := c.a
		a.Feedback = true
		snap := CurrentSnapshot(&a)
		if got := s.Access().Mode(&a, snap); got != mode[c.kind] {
			t.Errorf("%s: mode %v, want %v", c.name, got, mode[c.kind])
		}
		if got := s.Files().BrowseOpen(context.Background(), &a, snap); got != c.kind.ServesPaths() {
			t.Errorf("%s: BrowseOpen %v", c.name, got)
		}
		if got := s.Feedback().FeedbackOpen(&a); got != c.kind.TakesFeedback() {
			t.Errorf("%s: FeedbackOpen %v", c.name, got)
		}
		if !c.kind.ServesPaths() {
			if got := s.Files().ResolvePath(context.Background(), &a, snap, "/index.html"); got.Kind != TargetNotFound {
				t.Errorf("%s: a stored path resolved: %+v", c.name, got)
			}
		}
		view := s.ownerView(&a)
		if view.E2E != c.kind.Encrypted() || (view.E2ELink != "") != c.kind.Encrypted() {
			t.Errorf("%s: owner view E2E=%v link=%q", c.name, view.E2E, view.E2ELink)
		}
	}
}
