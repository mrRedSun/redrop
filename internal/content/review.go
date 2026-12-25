package content

import (
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/internal/review"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/internal/webcontract"
)

// Review guides on their artifact's host (DESIGN.md "Review guides"). The
// link is redrop's review page and two typed downloads; reviewers load the
// current round and append to it with two JSON POSTs that follow viewer
// feedback's order of checks. Anyone who may view the artifact now may
// respond; nothing is counted as a view.

// reviewBodyTimeout bounds how long a review request body may take.
const reviewBodyTimeout = 15 * time.Second

// isReviewPost reports a POST to one of the two review endpoints.
func isReviewPost(r *http.Request) bool {
	return r.Method == http.MethodPost && (r.URL.Path == webcontract.ReviewStatePath || r.URL.Path == webcontract.ReviewEventsPath)
}

// reviewPost answers POST /__redrop/review/state and /__redrop/review/events.
// Until the artifact is known to be a review, every answer is what a POST to
// any other reserved path gets, and a link that doesn't resolve spends miss
// budget. Then: origin, content type, access, the per-network limit, the
// body, and access again once the body has arrived.
func (h *ArtifactHandler) reviewPost(w http.ResponseWriter, r *http.Request, slug string) {
	a, d, ok := h.lookup(w, r, slug)
	switch {
	case !ok:
		return
	case d == sharing.ShowGone:
		h.unavailableMethod(w, r)
		return
	case !sharing.KindOf(a).ReviewPage():
		methodNotAllowed(w)
		return
	case !sameOriginPost(r, h.selfOrigin(a)):
		reviewAnswer(w, http.StatusForbidden, "cross_origin", "Responses can only be sent from this review page.")
		return
	case !jsonContent(r):
		reviewAnswer(w, http.StatusUnsupportedMediaType, "unsupported_media_type", "Send responses as JSON.")
		return
	case d == sharing.ShowGate:
		reviewAnswer(w, http.StatusForbidden, sharing.ReviewCodeAccess, "Your access to this page has ended. Reload it to continue.")
		return
	case !h.reviews.Take(h.clients.Network(r)):
		w.Header().Set("Retry-After", strconv.Itoa((60+h.cfg.Review.PerMinute-1)/h.cfg.Review.PerMinute))
		reviewAnswer(w, http.StatusTooManyRequests, "rate_limited", "Too many responses from your network. Wait a moment and try again.")
		return
	}
	limit := int64(review.EventRequestBytes)
	if r.URL.Path == webcontract.ReviewStatePath {
		limit = review.StateRequestBytes
	}
	body, status := readReviewBody(w, r, limit)
	if status != 0 {
		reviewAnswer(w, status, "invalid_request", "The request could not be read.")
		return
	}
	// The body may have taken a while: decide again on the artifact as it is now.
	if a, d, ok = h.lookup(w, r, slug); !ok {
		return
	}
	if d == sharing.ShowGone || d == sharing.ShowGate || !sharing.KindOf(a).ReviewPage() {
		reviewAnswer(w, http.StatusForbidden, sharing.ReviewCodeAccess, "Your access to this page has ended. Reload it to continue.")
		return
	}
	if r.URL.Path == webcontract.ReviewStatePath {
		h.reviewState(w, r, a, body)
	} else {
		h.reviewAppend(w, r, a, body)
	}
}

func (h *ArtifactHandler) reviewState(w http.ResponseWriter, r *http.Request, a *store.Artifact, body []byte) {
	req, err := review.DecodeStateRequest(body)
	if err != nil {
		reviewAnswer(w, http.StatusBadRequest, "invalid", err.Error())
		return
	}
	st, err := h.rounds.ReviewState(r.Context(), a, req.Version)
	if err != nil {
		h.reviewError(w, err)
		return
	}
	writeReviewJSON(w, http.StatusOK, reviewStateResponse{Version: st.Version, State: string(st.State), LastSeq: st.LastSeq, Review: st.Review})
}

func (h *ArtifactHandler) reviewAppend(w http.ResponseWriter, r *http.Request, a *store.Artifact, body []byte) {
	req, err := review.DecodeAppendRequest(body)
	if err != nil {
		reviewAnswer(w, http.StatusBadRequest, "invalid", err.Error())
		return
	}
	c, replayed, err := h.rounds.AppendReview(r.Context(), a, req)
	if err != nil {
		h.reviewError(w, err)
		return
	}
	status := http.StatusCreated
	if replayed {
		status = http.StatusOK
	}
	writeReviewJSON(w, status, committedResponse{Seq: c.Seq, Event: c.Event})
}

// reviewStateResponse is POST /__redrop/review/state's answer (the page's
// StateResponse).
type reviewStateResponse struct {
	Version int               `json:"version"`
	State   string            `json:"state"`
	LastSeq int               `json:"lastSeq"`
	Review  review.Projection `json:"review"`
}

// committedResponse is POST /__redrop/review/events's answer (the page's
// CommittedEvent): the event as committed, with its sequence number.
type committedResponse struct {
	Seq   int          `json:"seq"`
	Event review.Event `json:"event"`
}

// readReviewBody reads one bounded body within reviewBodyTimeout. It
// returns a non-zero status when the body can't be used.
func readReviewBody(w http.ResponseWriter, r *http.Request, limit int64) ([]byte, int) {
	http.NewResponseController(w).SetReadDeadline(time.Now().Add(reviewBodyTimeout))
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	var tooLarge *http.MaxBytesError
	switch {
	case errors.As(err, &tooLarge):
		return nil, http.StatusRequestEntityTooLarge
	case err != nil:
		return nil, http.StatusBadRequest
	}
	return body, 0
}

// reviewError maps a service error to its answer: typed codes the page
// knows, never internal detail.
func (h *ArtifactHandler) reviewError(w http.ResponseWriter, err error) {
	e := apperr.As(err)
	switch e.Kind {
	case apperr.KindInvalid:
		reviewAnswer(w, http.StatusBadRequest, "invalid", e.Msg)
	case apperr.KindConflict:
		reviewAnswer(w, http.StatusConflict, e.Code, e.Msg)
	case apperr.KindForbidden:
		reviewAnswer(w, http.StatusForbidden, sharing.ReviewCodeAccess, e.Msg)
	case apperr.KindNotFound:
		reviewAnswer(w, http.StatusConflict, sharing.ReviewCodeStaleVersion, "This review has a newer version. Reload the page to see it.")
	case apperr.KindUnavailable:
		// Guide parsing is busy, or the caller already went away: neither
		// is a fault, and the page retries a 503 after Retry-After.
		setRetryAfter(w, e)
		reviewAnswer(w, http.StatusServiceUnavailable, "busy", "The server is busy. Please try again.")
	default:
		h.log.Error("review request", "error", err)
		reviewAnswer(w, http.StatusInternalServerError, "internal", "Something went wrong. Please try again.")
	}
}

// reviewAnswer writes an endpoint's JSON error, without CORS headers.
func reviewAnswer(w http.ResponseWriter, status int, code, msg string) {
	writeReviewJSON(w, status, map[string]string{"error": code, "message": msg})
}

func writeReviewJSON(w http.ResponseWriter, status int, v any) {
	h := w.Header()
	h.Set("Content-Type", "application/json")
	h.Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	enc.Encode(v)
}

// serveReview answers a GET or HEAD on a review artifact's link: the review
// page at /, and guide.json and change.diff as typed downloads. Any version
// selected with ?redrop-version=N must be one viewers may open. Nothing else
// on the link exists: no site, listing or old-version path space.
func (h *ArtifactHandler) serveReview(w http.ResponseWriter, r *http.Request, a *store.Artifact) {
	d, ok := h.admit(w, r, a)
	if !ok {
		return
	}
	snap := sharing.CurrentSnapshot(a)
	if v := r.URL.Query().Get(webcontract.ParamVersion); v != "" {
		var err error
		if snap, err = h.selectVersion(r.Context(), a, v); err != nil {
			h.miss(w, r)
			return
		}
	}
	switch r.URL.Path {
	case "/":
		h.countView(w, r, a, d)
		h.reviewPage(w, r, a, snap)
	case "/" + review.GuideMember, "/" + review.DiffMember:
		f := h.rounds.ReviewMember(r.Context(), snap, r.URL.Path[1:])
		if f == nil {
			h.notFound(w, r)
			return
		}
		h.sendReviewMember(w, r, f)
	default:
		h.notFound(w, r)
	}
}

// sendReviewMember sends a member as data that no browser renders as a
// page: its pinned type, a sandbox policy, this origin only, never stored.
func (h *ArtifactHandler) sendReviewMember(w http.ResponseWriter, r *http.Request, f *store.File) {
	fh, err := h.files.OpenBlob(f)
	if err != nil {
		h.message(w, r, http.StatusInternalServerError, "Content unavailable", "The stored content could not be read.")
		return
	}
	defer fh.Close()
	hd := w.Header()
	hd.Set("Content-Type", f.ContentType)
	hd.Set("ETag", blobETag(f))
	hd.Set("Content-Security-Policy", "sandbox; default-src 'none'; frame-ancestors 'none'")
	hd.Set("Cross-Origin-Resource-Policy", "same-origin")
	hd.Set("Cache-Control", "private, no-store")
	disposition := "inline"
	if r.URL.Query().Has("download") {
		disposition = "attachment"
	}
	hd.Set("Content-Disposition", disposition+"; filename*=UTF-8''"+url.PathEscape(f.Path))
	http.ServeContent(w, r, "", time.Time{}, fh)
}

// reviewPageData is the review page's view model: the no-JavaScript
// fallback (what the review is, its two files) and the data attributes the
// review entry mounts from (web/review/http/shell.ts).
type reviewPageData struct {
	Title          string
	TLDR           string
	Version        int // the version shown
	CurrentVersion int // the artifact's current version, the only one that takes responses
	Base, Head     string
	Guide          string // download links, version-pinned
	Diff           string
	GuideETag      string
	DiffETag       string
	StatePath      string
	EventsPath     string
	// HighlightWorker and MarkdownWorker are the preview workers' exact URLs.
	HighlightWorker string
	MarkdownWorker  string
	Current         bool
}

func (h *ArtifactHandler) reviewPage(w http.ResponseWriter, r *http.Request, a *store.Artifact, snap sharing.Snapshot) {
	checked, err := h.rounds.ReviewGuide(r.Context(), snap)
	guide := h.rounds.ReviewMember(r.Context(), snap, review.GuideMember)
	diff := h.rounds.ReviewMember(r.Context(), snap, review.DiffMember)
	if e := apperr.As(err); err != nil && e.Kind == apperr.KindUnavailable {
		setRetryAfter(w, e)
		h.message(w, r, http.StatusServiceUnavailable, "Review busy", "This review could not be read just now. Please try again in a moment.")
		return
	}
	if err != nil || guide == nil || diff == nil {
		h.log.Error("review page", "id", a.ID, "version", snap.Version, "error", err)
		h.message(w, r, http.StatusInternalServerError, "Review unavailable", "This review could not be read. Please try again later.")
		return
	}
	pin := "?" + webcontract.ParamVersion + "=" + strconv.Itoa(snap.Version)
	g := checked.Guide
	data := reviewPageData{
		Title: a.Title, TLDR: g.TLDR, Version: snap.Version, CurrentVersion: a.CurrentVersion,
		Base: refLabel(g.Base), Head: refLabel(g.Head),
		Guide: selfRef(review.GuideMember + pin), Diff: selfRef(review.DiffMember + pin),
		GuideETag: blobETag(guide), DiffETag: blobETag(diff),
		StatePath: webcontract.ReviewStatePath, EventsPath: webcontract.ReviewEventsPath,
		Current: snap.Version == a.CurrentVersion,
	}
	h.pages.review(w, h.selfOrigin(a), data)
}

// refLabel is a ref as the page shows it: the label and a short commit ID.
func refLabel(r review.Ref) string {
	if r.SHA == "" {
		return r.Label + " (no commit ID)"
	}
	return r.Label + " @ " + r.SHA[:12]
}

// setRetryAfter sends e's retry delay in whole seconds, rounded up.
func setRetryAfter(w http.ResponseWriter, e *apperr.Error) {
	if e.RetryAfter > 0 {
		w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(e.RetryAfter.Seconds()))))
	}
}
