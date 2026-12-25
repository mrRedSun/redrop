package httpapi

import (
	"strconv"
	"time"

	"github.com/go-fuego/fuego"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/pkg/api"
)

// Review rounds for their owner (DESIGN.md "Review guides", "Owner API").
// Handlers parse the request and map results; the rules are the sharing
// service's.

// queryInt reads an optional non-negative integer query parameter.
func queryInt(c fuego.ContextNoBody, name string) (int, error) {
	q := c.QueryParam(name)
	if q == "" {
		return 0, nil
	}
	n, err := strconv.Atoi(q)
	if err != nil || n < 0 || q != strconv.Itoa(n) {
		return 0, apperr.Invalid("invalid %s", name)
	}
	return n, nil
}

func (h reviewAPI) reviewStatus(c fuego.ContextNoBody) (api.ReviewStatus, error) {
	version, err := queryInt(c, "version")
	if err != nil {
		return api.ReviewStatus{}, err
	}
	st, err := h.reviews.ReviewStatus(c.Context(), actorFrom(c.Context()), c.PathParam("id"), version)
	if err != nil {
		return api.ReviewStatus{}, err
	}
	return reviewStatusDTO(st), nil
}

// reviewEvents is a long poll: with wait=N it answers when an event
// follows the cursor, the round or the artifact changes state, or N seconds
// pass. The caller is checked again before a waited page is sent.
func (h reviewAPI) reviewEvents(c fuego.ContextNoBody) (api.ReviewEventPage, error) {
	q := sharing.ReviewEventsQuery{}
	var err error
	if q.Version, err = queryInt(c, "version"); err != nil {
		return api.ReviewEventPage{}, err
	}
	if q.After, err = queryInt(c, "after"); err != nil {
		return api.ReviewEventPage{}, err
	}
	wait, err := queryInt(c, "wait")
	if err != nil {
		return api.ReviewEventPage{}, err
	}
	q.Wait = time.Duration(wait) * time.Second
	page, err := h.reviews.ReviewEvents(c.Context(), actorFrom(c.Context()), c.PathParam("id"), q, recheckCaller)
	if err != nil {
		return api.ReviewEventPage{}, err
	}
	return reviewEventPageDTO(page), nil
}

func (h reviewAPI) reviewSummary(c fuego.ContextNoBody) (api.ReviewSummary, error) {
	version, err := queryInt(c, "version")
	if err != nil {
		return api.ReviewSummary{}, err
	}
	withResolved := false
	switch c.QueryParam("resolved") {
	case "", "false":
	case "true":
		withResolved = true
	default:
		return api.ReviewSummary{}, apperr.Invalid("resolved must be true or false")
	}
	sum, err := h.reviews.ReviewSummary(c.Context(), actorFrom(c.Context()), c.PathParam("id"), version, withResolved)
	if err != nil {
		return api.ReviewSummary{}, err
	}
	return reviewSummaryDTO(sum), nil
}

func (h reviewAPI) resolveReviewComment(c fuego.ContextWithBody[api.ResolveReviewCommentRequest]) (api.ReviewResolution, error) {
	body, err := authedBody(c)
	if err != nil {
		return api.ReviewResolution{}, err
	}
	version, err := strconv.Atoi(c.QueryParam("version"))
	if err != nil || version < 1 {
		return api.ReviewResolution{}, apperr.Invalid("version is required: the round the comment belongs to")
	}
	res, err := h.reviews.ResolveReviewComment(c.Context(), actorFrom(c.Context()), c.PathParam("id"), version, c.PathParam("comment"), body.Resolved)
	if err != nil {
		return api.ReviewResolution{}, err
	}
	return reviewResolutionDTO(res), nil
}
