package marketing

import (
	"bytes"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/pkg/api"
)

// The fixtures are what the dashboard API would send: dashboard.json decodes
// strictly into pkg/api's own response types, so a field the API does not
// have, or a value of another type, fails here and not on the landing page.
func TestDashboardFixtureIsTheAPIWire(t *testing.T) {
	var wire struct {
		Now       time.Time      `json:"now"`
		Artifacts []api.Artifact `json:"artifacts"`
		Versions  []api.Version  `json:"versions"`
		Comments  []api.Comment  `json:"comments"`
	}
	dec := json.NewDecoder(bytes.NewReader(Load().DashboardJSON))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&wire); err != nil {
		t.Fatal(err)
	}
	d := Load().Dashboard
	if len(wire.Artifacts) != len(d.Artifacts) || len(wire.Versions) != len(d.Versions) || len(wire.Comments) != len(d.Comments) {
		t.Fatalf("api types read %d/%d/%d entries, the fixture structs %d/%d/%d",
			len(wire.Artifacts), len(wire.Versions), len(wire.Comments), len(d.Artifacts), len(d.Versions), len(d.Comments))
	}
	for i, a := range d.Artifacts {
		w := wire.Artifacts[i]
		if w.ID != a.ID || w.Title != a.Title || w.Kind != a.Kind || w.Status != a.Status || w.Size != a.Size || w.Views != a.Views ||
			w.MaxViews != a.MaxViews || w.HasPassword != a.HasPassword || w.E2E != a.E2E || w.Online != a.Online ||
			w.ExpiresAt == nil || !w.ExpiresAt.Equal(a.ExpiresAt) {
			t.Errorf("artifact %d: api %+v, fixture %+v", i, w, a)
		}
	}
}

// The fixture structs add nothing of their own: each is a subset of the API
// type it stands for, field for field, with the same JSON name and type (a
// pointer in the API may be a plain value here, as the fixtures never leave
// a required time out).
func TestFixtureStructsAreSubsetsOfAPITypes(t *testing.T) {
	for _, pair := range []struct{ fixture, wire reflect.Type }{
		{reflect.TypeOf(Artifact{}), reflect.TypeOf(api.Artifact{})},
		{reflect.TypeOf(Version{}), reflect.TypeOf(api.Version{})},
		{reflect.TypeOf(Comment{}), reflect.TypeOf(api.Comment{})},
		{reflect.TypeOf(Quote{}), reflect.TypeOf(api.TextQuote{})},
	} {
		wire := map[string]reflect.Type{}
		for i := 0; i < pair.wire.NumField(); i++ {
			f := pair.wire.Field(i)
			wire[jsonName(f)] = f.Type
		}
		for i := 0; i < pair.fixture.NumField(); i++ {
			f := pair.fixture.Field(i)
			name := jsonName(f)
			want, ok := wire[name]
			if !ok {
				t.Errorf("%s.%s: the API type %s has no %q", pair.fixture.Name(), f.Name, pair.wire.Name(), name)
				continue
			}
			got, wireType := deref(f.Type), deref(want)
			// A comment's quote is compared by its own pair above.
			if got != wireType && !(got == reflect.TypeOf(Quote{}) && wireType == reflect.TypeOf(api.TextQuote{})) {
				t.Errorf("%s.%s is %s, the API's %s is %s", pair.fixture.Name(), f.Name, f.Type, pair.wire.Name(), want)
			}
		}
	}
}

func jsonName(f reflect.StructField) string {
	name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
	return name
}

func deref(t reflect.Type) reflect.Type {
	if t.Kind() == reflect.Pointer {
		return t.Elem()
	}
	return t
}
