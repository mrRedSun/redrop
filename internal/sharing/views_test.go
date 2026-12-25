package sharing

import (
	"reflect"
	"sort"
	"testing"

	"github.com/mrRedSun/redrop/internal/domain"
)

func fieldNames(v any) []string {
	var names []string
	typ := reflect.TypeOf(v)
	for i := 0; i < typ.NumField(); i++ {
		names = append(names, typ.Field(i).Name)
	}
	sort.Strings(names)
	return names
}

// TestViewerInfoFields pins what the info panel may tell a visitor
// (DESIGN.md "Info panel"). Adding a field here needs a privacy decision.
func TestViewerInfoFields(t *testing.T) {
	// Tunnel is what the visitor sees anyway: a running app.
	if got, want := fieldNames(ViewerInfo{}), []string{"CanOpen", "Current", "ExpiresAt", "Files", "Latest", "MaxViews", "Password",
		"Published", "Revisions", "Size", "Title", "Tunnel", "Version", "ViewsLeft"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("ViewerInfo fields changed:\n got %v\nwant %v", got, want)
	}
	// A revision is a number, a time and the owner's note: never sizes,
	// files, kind, uploader, or token.
	if got, want := fieldNames(Revision{}), []string{"Current", "Note", "Number", "Published"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("Revision fields changed:\n got %v\nwant %v", got, want)
	}
}

// TestModeFor: the only kind policy. HTML and bundles get the frame when the
// info button is on and are served directly when it is off; files always get
// redrop's own file page; end-to-end encrypted versions of every kind always
// get the decrypting viewer.
func TestModeFor(t *testing.T) {
	for _, tc := range []struct {
		kind      domain.Kind
		info, e2e bool
		want      Mode
	}{
		{domain.KindHTML, true, false, ModeFramed}, {domain.KindBundle, true, false, ModeFramed},
		{domain.KindHTML, false, false, ModeDirect}, {domain.KindBundle, false, false, ModeDirect},
		{domain.KindFile, true, false, ModeFilePage}, {domain.KindFile, false, false, ModeFilePage},
		{domain.KindHTML, true, true, ModeEncrypted}, {domain.KindBundle, false, true, ModeEncrypted},
		{domain.KindFile, true, true, ModeEncrypted}, {domain.KindFile, false, true, ModeEncrypted},
		// Tunnels get the frame as HTML does, never the encrypted viewer.
		{domain.KindTunnel, true, false, ModeFramed}, {domain.KindTunnel, false, false, ModeDirect},
		{domain.KindTunnel, true, true, ModeFramed}, {domain.KindTunnel, false, true, ModeDirect},
	} {
		if got := modeFor(tc.kind, tc.info, tc.e2e); got != tc.want {
			t.Errorf("modeFor(%s, %v, %v) = %v, want %v", tc.kind, tc.info, tc.e2e, got, tc.want)
		}
	}
}
