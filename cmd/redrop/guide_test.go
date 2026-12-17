package main

import (
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// exitSection returns the guide's "Exit codes" section.
func exitSection(t *testing.T) string {
	t.Helper()
	_, rest, ok := strings.Cut(guide, "\n## Exit codes\n")
	if !ok {
		t.Fatal("guide.md has no \"## Exit codes\" section")
	}
	section, _, _ := strings.Cut(rest, "\n## ")
	return section
}

// Every exit code of the table is documented in guide.md with the table's
// wording, and guide.md documents no other code. A line is "    N  text"; the
// text may continue on lines indented further.
func TestGuideDocumentsEveryExitCode(t *testing.T) {
	entry := regexp.MustCompile(`(?m)^ {4}(\d+) {2}(.*(?:\n {7}\S.*)*)`)
	documented := map[int]string{}
	for _, m := range entry.FindAllStringSubmatch(exitSection(t), -1) {
		code, _ := strconv.Atoi(m[1])
		if _, dup := documented[code]; dup {
			t.Errorf("guide.md lists exit code %d twice", code)
		}
		documented[code] = strings.Join(strings.Fields(m[2]), " ")
	}
	seen := map[int]bool{}
	for _, e := range exitCodes {
		if seen[e.Code] {
			t.Errorf("exitCodes lists %d twice", e.Code)
		}
		seen[e.Code] = true
		got, ok := documented[e.Code]
		if !ok {
			t.Errorf("exit code %d (%s) is not in guide.md", e.Code, e.Meaning)
			continue
		}
		if got != e.Meaning {
			t.Errorf("exit code %d: guide.md says %q, the exit table says %q", e.Code, got, e.Meaning)
		}
	}
	for code, text := range documented {
		if !seen[code] {
			t.Errorf("guide.md documents exit code %d (%s) that the CLI does not define", code, text)
		}
	}
}

// The named constants are the table's codes: nothing returns a code the
// table does not describe.
func TestExitConstantsAreInTheTable(t *testing.T) {
	inTable := map[int]bool{}
	for _, e := range exitCodes {
		inTable[e.Code] = true
	}
	for name, code := range map[string]int{
		"exitOK": exitOK, "exitGeneral": exitGeneral, "exitUsage": exitUsage, "exitAuth": exitAuth, "exitNotFound": exitNotFound,
		"exitTooLarge": exitTooLarge, "exitNetwork": exitNetwork, "exitGone": exitGone, "exitConfig": exitConfig, "exitTimeout": exitTimeout,
	} {
		if !inTable[code] {
			t.Errorf("%s = %d is missing from exitCodes", name, code)
		}
	}
	if len(inTable) != 10 {
		t.Errorf("exitCodes has %d distinct codes, want 10", len(inTable))
	}
}

// mapErr takes the code of an HTTP status from the table.
func TestExitForStatus(t *testing.T) {
	for status, want := range map[int]int{
		400: exitUsage, 422: exitUsage, 401: exitAuth, 403: exitAuth, 404: exitNotFound, 413: exitTooLarge,
		409: exitGone, 410: exitGone, 0: exitGeneral, 500: exitGeneral, 502: exitGeneral, 429: exitGeneral,
	} {
		if got := exitForStatus(status); got != want {
			t.Errorf("exitForStatus(%d) = %d, want %d", status, got, want)
		}
	}
	seen := map[int]int{}
	for _, e := range exitCodes {
		for _, s := range e.Statuses {
			if prev, dup := seen[s]; dup {
				t.Errorf("status %d maps to both %d and %d", s, prev, e.Code)
			}
			seen[s] = e.Code
		}
	}
}

// Every command a person can run is described in guide.md.
func TestGuideNamesEveryCommand(t *testing.T) {
	root := newRootCmd()
	for _, c := range root.Commands() {
		name := c.Name()
		if c.Hidden || name == "help" || name == "completion" {
			continue
		}
		if !regexp.MustCompile(`\bredrop ` + regexp.QuoteMeta(name) + `\b`).MatchString(guide) {
			t.Errorf("guide.md never mentions \"redrop %s\"", name)
		}
	}
}
