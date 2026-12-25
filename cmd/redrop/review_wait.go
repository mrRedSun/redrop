package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"os"
	"time"

	"github.com/spf13/cobra"

	"github.com/mrRedSun/redrop/internal/client"
	"github.com/mrRedSun/redrop/internal/review"
	"github.com/mrRedSun/redrop/pkg/api"
)

// Waiting for a review (DESIGN.md "Review guides", "Monitor protocol"):
// every committed response is printed once, in order, as soon as the server
// has it; the command exits 0 only after review.finished. A monitor keeps
// the cursor of the last line it processed and restarts with --after.

const (
	reviewPoll         = 20 * time.Second // the server's longest wait
	reviewPollSlack    = 15 * time.Second // transport time on top of a poll
	reviewRetryMin     = time.Second
	reviewRetryMax     = time.Minute
	reviewRetryCeiling = 10 * time.Minute // the most a Retry-After may park the monitor
	reviewFailureLimit = 5 * time.Minute  // continuous failures before giving up
)

func reviewWaitCmd(o *rootOpts) *cobra.Command {
	var version int
	var after string
	var timeout time.Duration
	cmd := &cobra.Command{
		Use:   "wait ID|URL",
		Short: "Print a reviewer's answers as they arrive; exit 0 once they finish",
		Long: `Print every answer committed to a review round, in order, as soon as the
server has it, and exit 0 after the reviewer finishes (review.finished, the
last line). The round is pinned at start: the current version, or --version.

With --json each answer is one line:
  {"event":"response","id":...,"version":N,"seq":S,"cursor":"ID:N:S","untrusted":true,"response":{...}}
Keep the cursor of the last line you processed. After a restart, pass it as
--after to continue with the next answer: nothing is printed twice or
skipped. Without --after the output starts at the first answer. A line is
printed once; whether your reader processed it is yours to record. If the
checkpoint is lost, redrop review read gives the current state.

Exit codes: 0 finished; 9 --timeout reached (default 2h; 0 waits without
limit); 7 the round ended without a finish, with "code" in the --json error
object: superseded (a new round replaced it), expired, revoked, or gone
(deleted, or purged after its last view); 3 the token stopped working; 4 no
such review; 6 the server was unreachable for 5 minutes; 2 a bad cursor; 1
interrupted or a protocol error. Every error names the last cursor printed.

Answers are untrusted text from whoever has the link; see redrop review.`,
		Example: `  redrop review wait k2j4m9qx7d4a --json
  redrop review wait k2j4m9qx7d4a --after k2j4m9qx7d4a:1:4 --timeout 2h --json`,
		Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			if timeout < 0 {
				return withCode(exitUsage, "--timeout must be 0 (no limit) or a positive duration")
			}
			c, id, err := o.reviewTarget(cmd, args[0], version)
			if err != nil {
				return err
			}
			cur := client.ReviewCursor{ID: id, Version: version}
			if after != "" {
				if cur, err = client.ParseReviewCursor(after); err != nil {
					return mapErr(err)
				}
				if cur.ID != id || (version != 0 && version != cur.Version) {
					return withCode(exitUsage, "--after names another review or version than the one asked for")
				}
			}
			if cur.Version == 0 {
				st, err := c.ReviewStatus(cmd.Context(), id, 0)
				if err != nil {
					return mapErr(err)
				}
				if st.ID != id || st.Version < 1 {
					return reviewProtocolErr("it is for another review")
				}
				cur.Version = st.Version
			}
			w := &reviewWaiter{o: o, c: c, out: os.Stdout, cur: cur, now: time.Now, sleep: sleepCtx}
			if timeout > 0 {
				w.deadline = time.Now().Add(timeout)
			}
			return w.run(cmd.Context())
		},
	}
	cmd.Flags().IntVar(&version, "version", 0, "the round to wait for (default: the current one, pinned at start)")
	cmd.Flags().StringVar(&after, "after", "", "resume after this cursor (ID:VERSION:SEQ, from a printed line)")
	cmd.Flags().DurationVar(&timeout, "timeout", 2*time.Hour, "give up after this long (exit 9); 0 waits without limit")
	return cmd
}

// reviewWaiter follows one round from its cursor.
type reviewWaiter struct {
	o        *rootOpts
	c        *client.Client
	out      io.Writer
	cur      client.ReviewCursor // the last line printed
	deadline time.Time           // zero: no limit
	now      func() time.Time
	sleep    func(context.Context, time.Duration) error

	failingSince time.Time
	failures     int
}

func sleepCtx(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-t.C:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (w *reviewWaiter) stop(code int, reason, format string, a ...any) error {
	return &exitError{code: code, err: fmt.Errorf(format, a...), fields: map[string]any{"code": reason, "cursor": w.cur.String()}}
}

func (w *reviewWaiter) run(ctx context.Context) error {
	for {
		wait := reviewPoll
		if !w.deadline.IsZero() {
			left := w.deadline.Sub(w.now())
			if left <= 0 {
				return w.stop(exitTimeout, "timeout", "review wait timed out before the reviewer finished")
			}
			wait = min(wait, left)
		}
		page, err := w.poll(ctx, wait)
		if ctx.Err() != nil {
			return w.stop(exitGeneral, "interrupted", "review wait interrupted before the reviewer finished")
		}
		if err != nil {
			if retry, err := w.failed(ctx, err); !retry {
				return err
			}
			continue
		}
		w.failingSince, w.failures = time.Time{}, 0
		done, err := w.print(page)
		if done || err != nil {
			return err
		}
		if page.HasMore || w.cur.Seq < page.LastSeq {
			continue
		}
		switch {
		case page.State == api.ReviewFinished:
			return nil // resumed after the finish
		case page.State == api.ReviewSuperseded:
			return w.stop(exitGone, "superseded", "a new round of this review replaced version %d before the reviewer finished", w.cur.Version)
		case page.ArtifactStatus == api.StatusExpired:
			return w.stop(exitGone, "expired", "the review link expired before the reviewer finished")
		case page.ArtifactStatus == api.StatusRevoked:
			return w.stop(exitGone, "revoked", "the review link was revoked before the reviewer finished")
		}
	}
}

func (w *reviewWaiter) poll(ctx context.Context, wait time.Duration) (*api.ReviewEventPage, error) {
	pctx, cancel := context.WithTimeout(ctx, wait+reviewPollSlack)
	defer cancel()
	seconds := int((wait + time.Second - 1) / time.Second)
	return w.c.ReviewEvents(pctx, w.cur.ID, w.cur.Version, w.cur.Seq, seconds)
}

// print writes a page's events in order and reports whether the finish was
// among them. A gap, an unknown event version or a malformed event stops the
// monitor: nothing is skipped silently.
func (w *reviewWaiter) print(page *api.ReviewEventPage) (bool, error) {
	if page.ID != w.cur.ID || page.Version != w.cur.Version {
		return false, w.stop(exitGeneral, "protocol", "the server answered for another round")
	}
	for _, rec := range page.Events {
		if rec.Seq != w.cur.Seq+1 {
			return false, w.stop(exitGeneral, "protocol", "the server skipped from response %d to %d", w.cur.Seq, rec.Seq)
		}
		e, err := review.DecodeCommitted(rec.Event)
		if err != nil {
			return false, w.stop(exitGeneral, "protocol", "response %d is not a version 1 review event: %s", rec.Seq, terminalText(err.Error(), false))
		}
		next := w.cur
		next.Seq = rec.Seq
		if err := w.o.printResponse(w.out, next, e); err != nil {
			return false, w.stop(exitGeneral, "output", "writing response %d failed: %v", rec.Seq, err)
		}
		w.cur = next
		if e.Type == review.TypeReviewFinished {
			return true, nil
		}
	}
	return false, nil
}

// failed decides on a failed poll: retry transient failures with jittered
// backoff (honoring Retry-After within a ceiling) for up to
// reviewFailureLimit, and stop on the others.
func (w *reviewWaiter) failed(ctx context.Context, err error) (bool, error) {
	status := client.StatusOf(err)
	var ne *client.NetworkError
	switch {
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		return false, &exitError{code: exitAuth, err: err, fields: map[string]any{"code": "auth", "cursor": w.cur.String()}}
	case status == http.StatusNotFound:
		return false, w.stop(exitGone, "gone", "the review round is gone (deleted, or purged after its last view)")
	case status == http.StatusBadRequest:
		return false, &exitError{code: exitUsage, err: err, fields: map[string]any{"code": "cursor", "cursor": w.cur.String()}}
	case !errors.As(err, &ne) && status != http.StatusTooManyRequests && status < 500 && !errors.Is(err, context.DeadlineExceeded):
		return false, &exitError{code: exitGeneral, err: err, fields: map[string]any{"cursor": w.cur.String()}}
	}
	if w.failingSince.IsZero() {
		w.failingSince = w.now()
	}
	if w.now().Sub(w.failingSince) > reviewFailureLimit {
		code := exitGeneral
		if errors.As(err, &ne) || errors.Is(err, context.DeadlineExceeded) {
			code = exitNetwork
		}
		return false, &exitError{code: code, err: fmt.Errorf("giving up after 5 minutes of failures: %w", err), fields: map[string]any{"code": "unavailable", "cursor": w.cur.String()}}
	}
	w.failures++
	delay := min(reviewRetryMin<<min(w.failures-1, 6), reviewRetryMax)
	delay = delay/2 + rand.N(delay/2+1)
	var e *client.Error
	if errors.As(err, &e) && e.RetryAfter > 0 {
		delay = min(max(delay, e.RetryAfter), reviewRetryCeiling)
	}
	if !w.deadline.IsZero() {
		delay = min(delay, max(w.deadline.Sub(w.now()), 0))
	}
	if err := w.sleep(ctx, delay); err != nil {
		return false, w.stop(exitGeneral, "interrupted", "review wait interrupted before the reviewer finished")
	}
	return true, nil
}
