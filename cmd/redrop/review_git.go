package main

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os/exec"
	"time"

	"github.com/mrRedSun/redrop/internal/review"
)

// verifyGit checks that diff is byte for byte what this repository's git
// diff gives for the guide's base and head commits, with the recipe redrop
// guide documents. It runs locally only: no fetch, no network; commits the
// repository lacks fail the check. The commit IDs come from the checked
// guide (full hexadecimal IDs), never from a label or a shell string.
func verifyGit(ctx context.Context, g *review.Guide, diff []byte) error {
	if g.Base.SHA == "" || g.Head.SHA == "" {
		return withCode(exitUsage, "--verify-git needs full commit IDs for base and head in guide.json")
	}
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", "-c", "core.quotePath=true", "diff", "--no-color", "--no-ext-diff", "--no-textconv",
		"--src-prefix=a/", "--dst-prefix=b/", "--find-renames", "-U3", g.Base.SHA, g.Head.SHA, "--")
	var out limitedBuffer
	out.limit = review.DiffBytes + 1
	var stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &stderr
	if err := cmd.Run(); err != nil {
		var ee *exec.Error
		if errors.As(err, &ee) {
			return withCode(exitGeneral, "--verify-git: git is not available: %v", err)
		}
		return withCode(exitUsage, "--verify-git: git diff %.12s %.12s failed (are both commits in this repository?): %s", g.Base.SHA, g.Head.SHA, terminalText(firstLine(stderr.String()), false))
	}
	if out.over || !bytes.Equal(out.buf.Bytes(), diff) {
		return withCode(exitUsage, "--verify-git: change.diff is not git diff %.12s %.12s with the recipe in redrop guide; regenerate it or the guide", g.Base.SHA, g.Head.SHA)
	}
	return nil
}

// limitedBuffer keeps at most limit bytes and notes when more arrived.
type limitedBuffer struct {
	buf   bytes.Buffer
	limit int
	over  bool
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if room := b.limit - b.buf.Len(); room < len(p) {
		b.over = true
		b.buf.Write(p[:max(room, 0)])
		return len(p), io.ErrShortWrite
	}
	return b.buf.Write(p)
}

func firstLine(s string) string {
	if i := bytes.IndexByte([]byte(s), '\n'); i >= 0 {
		return s[:i]
	}
	return s
}
