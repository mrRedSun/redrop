package main

import "fmt"

// Exit codes (documented in `redrop guide`, which a test keeps in step with
// exitCodes below).
const (
	exitOK       = 0
	exitGeneral  = 1
	exitUsage    = 2
	exitAuth     = 3
	exitNotFound = 4
	exitTooLarge = 5
	exitNetwork  = 6
	exitGone     = 7
	exitConfig   = 8
	// exitTimeout: redrop review wait reached its --timeout before the
	// review was finished.
	exitTimeout = 9
)

// exitSpec describes one exit code: how guide.md words it, and which HTTP
// statuses of the server's answer map to it.
type exitSpec struct {
	Code     int
	Meaning  string
	Statuses []int
}

// exitCodes is the single list of exit codes. mapErr takes the code of an
// HTTP status from it, and the guide's "Exit codes" section must list the
// same codes with the same wording (TestGuideDocumentsEveryExitCode).
var exitCodes = []exitSpec{
	{exitOK, "success", nil},
	{exitGeneral, "other error", nil},
	{exitUsage, "usage error (bad flag/argument, invalid TTL, ...)", []int{400, 422}},
	{exitAuth, "authentication/permission error (bad or revoked token)", []int{401, 403}},
	{exitNotFound, "not found", []int{404}},
	{exitTooLarge, "too large / quota exceeded", []int{413}},
	{exitNetwork, "network error (server unreachable)", nil},
	{exitGone, "conflict or gone (e.g. link already used up; a review round that ended unfinished)", []int{409, 410}},
	{exitConfig, "not configured (run redrop login or set REDROP_URL/REDROP_TOKEN)", nil},
	{exitTimeout, "redrop review wait reached its --timeout before the reviewer finished", nil},
}

// exitForStatus is the exit code of an HTTP status, or exitGeneral.
func exitForStatus(status int) int {
	for _, e := range exitCodes {
		for _, s := range e.Statuses {
			if s == status {
				return e.Code
			}
		}
	}
	return exitGeneral
}

type exitError struct {
	code int
	err  error
	// fields are added to the --json error object (for example a
	// machine-readable "code" and the last "cursor"), never to plain output.
	fields map[string]any
}

func (e *exitError) Error() string { return e.err.Error() }
func (e *exitError) Unwrap() error { return e.err }

func withCode(code int, format string, a ...any) error {
	return &exitError{code: code, err: fmt.Errorf(format, a...)}
}
