package review

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// Checked is a guide that was validated against its change: every anchor
// lands, so code that reads it never meets a dangling reference.
type Checked struct {
	Guide    *Guide
	Diff     *Diff
	Warnings []Problem // the guide is accepted with these
}

// Check validates guide.json and change.diff together: each on its own,
// then the guide's diffSha256 against the diff's bytes and every excerpt,
// note and file against the parsed diff. Missing or partial anchors are
// errors (nothing guesses a nearest line); files no stop lists, refs
// without commit IDs and very long stops are warnings. The error is an
// *Error listing problems of both files.
func Check(guideData, diffData []byte) (*Checked, error) {
	ps := &Problems{}
	g := parseGuide(guideData, ps)
	d, err := ParseDiff(diffData)
	if err != nil {
		var de *DiffError
		if errors.As(err, &de) {
			at := ""
			if de.Line > 0 {
				at = "line " + strconv.Itoa(de.Line)
			}
			ps.add(DiffMember, at, de.Code, "%s", de.Msg)
		}
	}
	if g != nil && len(diffData) <= DiffBytes {
		if sum := sha256.Sum256(diffData); hex.EncodeToString(sum[:]) != g.DiffSHA256 {
			ps.add(GuideMember, "diffSha256", CodeDigest, "does not match change.diff (sha256 %s); write the guide for these exact bytes", hex.EncodeToString(sum[:]))
		}
	}
	if g == nil || d == nil {
		return nil, ps.err()
	}
	for i := range g.Stops {
		checkStop(&g.Stops[i], d, indexPath("stops", i), ps)
	}
	if err := ps.err(); err != nil {
		return nil, err
	}
	return &Checked{Guide: g, Diff: d, Warnings: warnings(g, d)}, nil
}

func checkStop(s *Stop, d *Diff, at string, ps *Problems) {
	bad := func(where, code, format string, a ...any) { ps.add(GuideMember, where, code, format, a...) }
	for i, f := range s.Files {
		if f.Path != "" && d.File(f.Path) == nil {
			bad(joinPath(indexPath(joinPath(at, "files"), i), "path"), CodeUnknownFile, "the change has no file %s; use the new path, or the old path of a deleted file", f.Path)
		}
	}
	rows := 0
	for i, e := range s.Excerpts {
		eat := indexPath(joinPath(at, "excerpts"), i)
		f := anchorFile(s, d, e.Path, joinPath(eat, "path"), bad)
		if f == nil {
			continue
		}
		if f.Binary {
			bad(joinPath(eat, "path"), CodeBinaryTarget, "%s is a binary file; list it in files instead", e.Path)
			continue
		}
		if missing := missingLines(f, e.Side, e.Start, e.End); missing != "" {
			bad(joinPath(eat, "end"), CodeGap, "%s %d..%d misses %s; split the excerpt or regenerate the diff with more context", e.Side, e.Start, e.End, missing)
			continue
		}
		rows += excerptRows(f, e.Side, e.Start, e.End)
	}
	if rows > ExcerptRowsPerStop {
		bad(joinPath(at, "excerpts"), CodeExcerptRows, "the excerpts show %d diff rows; a stop shows at most %d", rows, ExcerptRowsPerStop)
	}
	for i, n := range s.Notes {
		nat := indexPath(joinPath(at, "notes"), i)
		f := anchorFile(s, d, n.Path, joinPath(nat, "path"), bad)
		if f == nil {
			continue
		}
		if f.Binary {
			bad(joinPath(nat, "path"), CodeBinaryTarget, "%s is a binary file", n.Path)
		} else if f.Row(n.Side, n.Line) == nil {
			bad(joinPath(nat, "line"), CodeMissingLine, "the diff does not show %s line %d of %s", n.Side, n.Line, n.Path)
		}
	}
}

// anchorFile is the diff file an excerpt or note names, which the stop must
// list among its files.
func anchorFile(s *Stop, d *Diff, path, at string, bad func(string, string, string, ...any)) *DiffFile {
	if path == "" {
		return nil
	}
	f := d.File(path)
	switch {
	case f == nil:
		bad(at, CodeUnknownFile, "the change has no file %s; use the new path, or the old path of a deleted file", path)
	case !s.Lists(path):
		bad(at, CodeNotListed, "list %s in this stop's files too", path)
		return nil
	}
	return f
}

// missingLines describes the lines of start..end on side that the diff does
// not show, as ranges ("49..52, 60"), or "" when every line is shown.
func missingLines(f *DiffFile, side Side, start, end int) string {
	var parts []string
	for n := start; n <= end; n++ {
		if f.Row(side, n) != nil {
			continue
		}
		last := n
		for last+1 <= end && f.Row(side, last+1) == nil {
			last++
		}
		if last == n {
			parts = append(parts, strconv.Itoa(n))
		} else {
			parts = append(parts, fmt.Sprintf("%d..%d", n, last))
		}
		if len(parts) == 5 {
			parts = append(parts, "…")
			break
		}
		n = last
	}
	return strings.Join(parts, ", ")
}

// excerptRows counts the rows an excerpt shows: within each hunk, every row
// from its first to its last line in range, so removed (or added) lines
// between them stay visible.
func excerptRows(f *DiffFile, side Side, start, end int) int {
	first, _ := f.row(side, start)
	last, _ := f.row(side, end)
	rows := 0
	for h := first.hunk; h <= last.hunk; h++ {
		lo, hi := 0, len(f.Hunks[h].Lines)-1
		if h == first.hunk {
			lo = first.index
		}
		if h == last.hunk {
			hi = last.index
		}
		rows += hi - lo + 1
	}
	return rows
}

// warnings are what check reports without refusing the guide.
func warnings(g *Guide, d *Diff) []Problem {
	var out []Problem
	for _, r := range []struct {
		at  string
		ref Ref
	}{{"base", g.Base}, {"head", g.Head}} {
		if r.ref.SHA == "" {
			out = append(out, Problem{File: GuideMember, At: r.at, Code: WarnUnverified, Message: "no commit ID: the reviewer can't tell which revision this is"})
		}
	}
	listed := map[string]bool{}
	for i, s := range g.Stops {
		for _, f := range s.Files {
			listed[f.Path] = true
		}
		if words := len(strings.Fields(s.Summary)); words > 250 {
			out = append(out, Problem{File: GuideMember, At: joinPath(indexPath("stops", i), "summary"), Code: WarnLongStop,
				Message: fmt.Sprintf("%d words; aim for 60 to 120 and split long stops", words)})
		}
	}
	for _, f := range d.Files {
		if !listed[f.Path] {
			out = append(out, Problem{File: DiffMember, At: "", Code: WarnUncovered, Message: "no stop lists " + f.Path})
		}
	}
	return out
}
