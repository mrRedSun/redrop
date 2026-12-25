package cliconfig

import "testing"

func TestResolverPrecedence(t *testing.T) {
	env := func(m map[string]string) func(string) string {
		return func(k string) string { return m[k] }
	}
	saved := File{URL: "https://saved.example", Token: "rdp_saved"}
	both := map[string]string{EnvURL: "https://env.example", EnvToken: "rdp_env"}
	for _, tc := range []struct {
		name         string
		r            Resolver
		wantURL, tok string
	}{
		{"nothing", Resolver{Getenv: env(nil)}, "", ""},
		{"saved login only", Resolver{Saved: saved, Getenv: env(nil)}, "https://saved.example", "rdp_saved"},
		{"environment beats saved", Resolver{Saved: saved, Getenv: env(both)}, "https://env.example", "rdp_env"},
		{"flags beat environment and saved", Resolver{Flags: Flags{URL: "https://flag.example", Token: "rdp_flag"}, Saved: saved, Getenv: env(both)}, "https://flag.example", "rdp_flag"},
		{"each value on its own", Resolver{Flags: Flags{URL: "https://flag.example"}, Saved: saved, Getenv: env(map[string]string{EnvToken: "rdp_env"})}, "https://flag.example", "rdp_env"},
		{"blank values fall through", Resolver{Flags: Flags{URL: "  ", Token: ""}, Saved: saved, Getenv: env(map[string]string{EnvURL: " ", EnvToken: ""})}, "https://saved.example", "rdp_saved"},
		{"values are trimmed", Resolver{Flags: Flags{URL: " https://flag.example\n", Token: " rdp_flag "}, Getenv: env(nil)}, "https://flag.example", "rdp_flag"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := tc.r.URL(); got != tc.wantURL {
				t.Errorf("URL = %q, want %q", got, tc.wantURL)
			}
			if got := tc.r.Token(); got != tc.tok {
				t.Errorf("Token = %q, want %q", got, tc.tok)
			}
		})
	}
}

// A zero Resolver reads the process environment.
func TestResolverDefaultsToProcessEnvironment(t *testing.T) {
	t.Setenv(EnvURL, "https://env.example")
	t.Setenv(EnvToken, "rdp_env")
	r := Resolver{}
	if r.URL() != "https://env.example" || r.Token() != "rdp_env" {
		t.Errorf("got %q %q", r.URL(), r.Token())
	}
}
