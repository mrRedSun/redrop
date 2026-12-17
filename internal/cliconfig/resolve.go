package cliconfig

import (
	"os"
	"strings"
)

// Environment variables that override the saved login.
const (
	EnvURL   = "REDROP_URL"
	EnvToken = "REDROP_TOKEN"
)

// Flags are the --url and --token values given on the command line.
type Flags struct{ URL, Token string }

// Resolver decides the server URL and API token: flags, then the
// environment, then the saved login. Every command, including login, asks
// it, so the precedence lives in one place.
type Resolver struct {
	Flags Flags
	Saved File
	// Getenv reads the environment; nil means os.Getenv.
	Getenv func(string) string
}

func (r Resolver) env(name string) string {
	if r.Getenv != nil {
		return r.Getenv(name)
	}
	return os.Getenv(name)
}

// URL is the server URL: --url, $REDROP_URL, then the saved one. Empty
// when none is set.
func (r Resolver) URL() string {
	return firstNonEmpty(r.Flags.URL, r.env(EnvURL), r.Saved.URL)
}

// Token is the API token: --token, $REDROP_TOKEN, then the saved one. Empty
// when none is set.
func (r Resolver) Token() string {
	return firstNonEmpty(r.Flags.Token, r.env(EnvToken), r.Saved.Token)
}

func firstNonEmpty(v ...string) string {
	for _, s := range v {
		if strings.TrimSpace(s) != "" {
			return strings.TrimSpace(s)
		}
	}
	return ""
}
