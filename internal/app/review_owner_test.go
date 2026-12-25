package app

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/internal/client"
	"github.com/mrRedSun/redrop/internal/review"
	"github.com/mrRedSun/redrop/pkg/api"
)

// The owner's review API (DESIGN.md "Review guides", "Owner API").

func TestReviewOwnerReads(t *testing.T) {
	t.Setenv("REDROP_REVIEW_BURST", "100")
	h := newHarness(t)
	c := client.New(h.srv.URL, h.setupAdmin())
	ctx := context.Background()
	a := h.publishReview(c, client.ReviewOptions{})
	line := map[string]any{"kind": "line", "path": "greet.go", "side": "new", "start": 5, "end": 5}
	steps := []map[string]any{
		{"v": 1, "type": "comment.added", "id": eventID("e", 1), "commentId": eventID("c", 1), "stopId": "default-name", "target": line, "body": "Why?"},
		{"v": 1, "type": "comment.added", "id": eventID("e", 2), "commentId": eventID("c", 2), "stopId": "docs", "target": map[string]any{"kind": "stop"}, "body": "Drop this"},
		{"v": 1, "type": "comment.deleted", "id": eventID("e", 3), "commentId": eventID("c", 2)},
		{"v": 1, "type": "answer.set", "id": eventID("e", 4), "name": "Sam", "stopId": "default-name", "questionId": "spaces", "optionId": nil, "body": "Yes"},
		{"v": 1, "type": "verdict.set", "id": eventID("e", 5), "stopId": "docs", "verdict": "looks-good"},
	}
	for i, ev := range steps {
		r, b := h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, i, ev))
		if r.StatusCode != http.StatusCreated {
			t.Fatalf("step %d: %d %s", i, r.StatusCode, b)
		}
	}
	st, err := c.ReviewStatus(ctx, a.ID, 0)
	if err != nil {
		t.Fatal(err)
	}
	if st.Version != 1 || st.State != api.ReviewOpen || st.LastSeq != 5 || st.Comments != 1 || st.Answered != 1 || st.Questions != 2 || st.Verdicts != 1 || st.Stops != 2 || st.Head.SHA == "" || len(st.DiffSHA256) != 64 || !st.Current {
		t.Fatalf("status %+v", st)
	}
	page, err := c.ReviewEvents(ctx, a.ID, 1, 2, 0)
	if err != nil || len(page.Events) != 3 || page.Events[0].Seq != 3 || page.HasMore || page.LastSeq != 5 {
		t.Fatalf("events after 2: %+v %v", page, err)
	}
	for _, rec := range page.Events {
		if _, err := review.DecodeCommitted(rec.Event); err != nil {
			t.Fatalf("event %d is not a committed event: %v %s", rec.Seq, err, rec.Event)
		}
	}
	if _, err := c.ReviewEvents(ctx, a.ID, 1, 6, 0); client.StatusOf(err) != 400 {
		t.Fatalf("a cursor ahead of the round: %v", err)
	}
	sum, err := c.ReviewSummary(ctx, a.ID, 1, false)
	if err != nil {
		t.Fatal(err)
	}
	if !sum.Provisional || sum.AsOfSeq != 5 || sum.Verdict != nil || sum.UnresolvedCount != 1 || len(sum.Stops) != 2 ||
		len(sum.Stops[0].Comments) != 1 || sum.Stops[0].Comments[0].Quote == nil || sum.Stops[0].Answers[0].Question == "" ||
		len(sum.Stops[1].Comments) != 0 || len(sum.Unanswered) != 1 || sum.Reviewer.Verified || len(sum.Reviewer.Names) != 1 {
		b, _ := json.Marshal(sum)
		t.Fatalf("summary %s", b)
	}
	// Resolving waits for the finish, then is idempotent and undoable.
	if _, err := c.ResolveReviewComment(ctx, a.ID, 1, eventID("c", 1), true); client.ErrorCode(err) != api.CodeReviewOpen {
		t.Fatalf("resolve before finish: %v", err)
	}
	fin := map[string]any{"v": 1, "type": "review.finished", "id": eventID("f", 1), "verdict": "approve", "summary": "Fine"}
	h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 5, fin))
	for range 2 {
		res, err := c.ResolveReviewComment(ctx, a.ID, 1, eventID("c", 1), true)
		if err != nil || !res.Resolved || res.ResolvedAt == nil {
			t.Fatalf("resolve: %+v %v", res, err)
		}
	}
	if _, err := c.ResolveReviewComment(ctx, a.ID, 1, eventID("c", 2), true); client.StatusOf(err) != 404 {
		t.Fatalf("a deleted comment: %v", err)
	}
	sum, _ = c.ReviewSummary(ctx, a.ID, 1, false)
	if sum.Provisional || sum.Verdict == nil || *sum.Verdict != "approve" || sum.UnresolvedCount != 0 || len(sum.Stops[0].Comments) != 0 {
		t.Fatalf("finished summary %+v", sum)
	}
	if all, _ := c.ReviewSummary(ctx, a.ID, 1, true); len(all.Stops[0].Comments) != 1 || all.Stops[0].Comments[0].ResolvedAt == nil {
		t.Fatalf("resolved comments with --all: %+v", all.Stops[0].Comments)
	}
	if res, err := c.ResolveReviewComment(ctx, a.ID, 1, eventID("c", 1), false); err != nil || res.Resolved {
		t.Fatalf("undo: %+v %v", res, err)
	}
	// Other users' artifacts and other kinds.
	page2 := h.share(c, "<p>x</p>", client.PublishOptions{})
	if _, err := c.ReviewStatus(ctx, page2.ID, 0); client.ErrorCode(err) != api.CodeNotReview {
		t.Fatalf("a page: %v", err)
	}
	if _, err := c.ReviewStatus(ctx, "nope", 0); client.StatusOf(err) != 404 {
		t.Fatalf("unknown: %v", err)
	}
	if _, err := c.ReviewStatus(ctx, a.ID, 9); client.StatusOf(err) != 404 {
		t.Fatalf("a version without a round: %v", err)
	}
}

func TestReviewLongPoll(t *testing.T) {
	t.Setenv("REDROP_REVIEW_BURST", "100")
	t.Setenv("REDROP_REVIEW_MAX_WAITS", "1")
	h := newHarness(t)
	c := client.New(h.srv.URL, h.setupAdmin())
	ctx := context.Background()
	a := h.publishReview(c, client.ReviewOptions{})

	// A commit wakes a waiting poll.
	done := make(chan *api.ReviewEventPage, 1)
	go func() {
		page, err := c.ReviewEvents(ctx, a.ID, 1, 0, 10)
		if err != nil {
			t.Error(err)
		}
		done <- page
	}()
	time.Sleep(300 * time.Millisecond) // the poll is waiting
	start := time.Now()
	h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 0, verdictEvent(eventID("e", 1))))
	select {
	case page := <-done:
		if len(page.Events) != 1 || page.Events[0].Seq != 1 || time.Since(start) > 5*time.Second {
			t.Fatalf("woken page %+v after %s", page, time.Since(start))
		}
	case <-time.After(8 * time.Second):
		t.Fatal("the poll was not woken")
	}

	// A poll that waits gets an empty page at its deadline.
	start = time.Now()
	page, err := c.ReviewEvents(ctx, a.ID, 1, 1, 1)
	if err != nil || len(page.Events) != 0 || time.Since(start) < 900*time.Millisecond {
		t.Fatalf("timeout page %+v %v after %s", page, err, time.Since(start))
	}

	// A cancelled poll gives its slot back.
	cctx, cancel := context.WithCancel(ctx)
	errc := make(chan error, 1)
	go func() {
		_, err := c.ReviewEvents(cctx, a.ID, 1, 1, 20)
		errc <- err
	}()
	time.Sleep(300 * time.Millisecond)
	if _, err := c.ReviewEvents(ctx, a.ID, 1, 1, 1); client.StatusOf(err) != http.StatusServiceUnavailable {
		t.Fatalf("the waiting poll holds the only slot: %v", err)
	}
	cancel()
	if err := <-errc; !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled poll: %v", err)
	}
	waitUntil(t, func() bool {
		_, err := c.ReviewEvents(ctx, a.ID, 1, 1, 1)
		return err == nil
	})

	// The busy answer carries Retry-After.
	go c.ReviewEvents(ctx, a.ID, 1, 1, 5)
	time.Sleep(300 * time.Millisecond)
	_, err = c.ReviewEvents(ctx, a.ID, 1, 1, 1)
	var e *client.Error
	if !errors.As(err, &e) || e.Status != http.StatusServiceUnavailable || e.RetryAfter <= 0 || e.Title != api.CodeReviewBusy {
		t.Fatalf("busy: %#v", err)
	}
}

// One user holding their share of the long polls, or of one review's, never
// blocks another user's wait (security review: the cap used to be global
// only).
func TestReviewLongPollCapsPerUserAndArtifact(t *testing.T) {
	t.Setenv("REDROP_REVIEW_BURST", "100")
	h := newHarness(t)
	victim := client.New(h.srv.URL, h.setupAdmin())
	greedy := client.New(h.srv.URL, h.secondUser("greedy"))
	mine := h.publishReview(greedy, client.ReviewOptions{})
	other := h.publishReview(greedy, client.ReviewOptions{})
	theirs := h.publishReview(victim, client.ReviewOptions{})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var wg sync.WaitGroup
	var refused atomic.Int32
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := greedy.ReviewEvents(ctx, mine.ID, 1, 0, 20); client.ErrorCode(err) == api.CodeReviewBusy {
				refused.Add(1)
			}
		}()
	}
	waitUntil(t, func() bool { return refused.Load() == 4 })
	if _, err := greedy.ReviewEvents(context.Background(), other.ID, 1, 0, 1); client.ErrorCode(err) != api.CodeReviewBusy {
		t.Fatalf("a fifth wait of one user: %v", err)
	}
	// greedy holds 4 waits on mine (the per-artifact and per-user caps); the
	// victim's own wait still goes through and times out normally.
	start := time.Now()
	page, err := victim.ReviewEvents(context.Background(), theirs.ID, 1, 0, 1)
	if err != nil || len(page.Events) != 0 || time.Since(start) < 900*time.Millisecond {
		t.Fatalf("the other user's wait: %+v %v after %s", page, err, time.Since(start))
	}
	cancel()
	wg.Wait()
}

// A long poll the client abandons (it closes the connection or its own
// deadline passes) ends quietly: it is not an internal error, and nothing is
// logged at ERROR.
func TestReviewLongPollAbandonedQuietly(t *testing.T) {
	t.Setenv("REDROP_REVIEW_BURST", "100")
	t.Setenv("REDROP_REVIEW_MAX_WAITS_PER_USER", "1")
	var logs syncBuffer
	h := newHarnessWith(t, slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug})), Options{})
	c := client.New(h.srv.URL, h.setupAdmin())
	a := h.publishReview(c, client.ReviewOptions{})
	for _, end := range []string{"cancel", "deadline"} {
		ctx, cancel := context.WithCancel(context.Background())
		if end == "deadline" {
			ctx, cancel = context.WithTimeout(context.Background(), 300*time.Millisecond)
		}
		errc := make(chan error, 1)
		go func() {
			_, err := c.ReviewEvents(ctx, a.ID, 1, 0, 20)
			errc <- err
		}()
		if end == "cancel" {
			time.Sleep(300 * time.Millisecond)
			cancel()
		}
		if err := <-errc; err == nil {
			t.Fatalf("%s: the poll answered", end)
		}
		cancel()
	}
	// The server notices the closed connection and gives the only slot back
	// (one wait per user here); the handler has then answered and logged.
	waitUntil(t, func() bool {
		_, err := c.ReviewEvents(context.Background(), a.ID, 1, 0, 1)
		return err == nil
	})
	time.Sleep(200 * time.Millisecond)
	if out := logs.String(); strings.Contains(out, "level=ERROR") {
		t.Fatalf("an abandoned poll was logged as an error:\n%s", out)
	}
}

// A token revoked while its poll waits gets nothing it waited for.
func TestReviewLongPollRechecksTheCaller(t *testing.T) {
	t.Setenv("REDROP_REVIEW_BURST", "100")
	h := newHarness(t)
	admin := client.New(h.srv.URL, h.setupAdmin())
	r := h.do("POST", "/api/v1/tokens", api.CreateTokenRequest{Name: "monitor"}, true)
	expectStatus(t, r, 201, "token")
	tok := decode[api.CreatedToken](t, r)
	c := client.New(h.srv.URL, tok.Secret)
	a := h.publishReview(admin, client.ReviewOptions{})
	errc := make(chan error, 1)
	go func() {
		_, err := c.ReviewEvents(context.Background(), a.ID, 1, 0, 20)
		errc <- err
	}()
	time.Sleep(300 * time.Millisecond)
	expectStatus(t, h.do("DELETE", "/api/v1/tokens/"+tok.ID, nil, true), 200, "delete token")
	h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 0, verdictEvent(eventID("e", 1))))
	select {
	case err := <-errc:
		if client.StatusOf(err) != http.StatusUnauthorized {
			t.Fatalf("after revocation: %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the poll did not end")
	}
}

// A lifecycle change ends a wait: revoking answers at once.
func TestReviewLongPollEndsOnRevocation(t *testing.T) {
	h := newHarness(t)
	c := client.New(h.srv.URL, h.setupAdmin())
	a := h.publishReview(c, client.ReviewOptions{})
	done := make(chan *api.ReviewEventPage, 1)
	go func() {
		page, _ := c.ReviewEvents(context.Background(), a.ID, 1, 0, 20)
		done <- page
	}()
	time.Sleep(300 * time.Millisecond)
	if _, err := c.UpdateArtifact(context.Background(), a.ID, &api.UpdateArtifactRequest{Revoked: ptr(true)}); err != nil {
		t.Fatal(err)
	}
	select {
	case page := <-done:
		if page == nil || page.ArtifactStatus != api.StatusRevoked {
			t.Fatalf("page %+v", page)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the poll did not end")
	}
}

func waitUntil(t *testing.T, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatal("condition not reached")
		}
		time.Sleep(20 * time.Millisecond)
	}
}
