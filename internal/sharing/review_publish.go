package sharing

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/internal/domain"
	"github.com/mrRedSun/redrop/internal/review"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/pkg/api"
)

// Publishing review guides (DESIGN.md "Review guides"). A review is a typed
// document the publisher asks for by kind: exactly guide.json and
// change.diff, uploaded as a tar.gz like a bundle, checked with
// internal/review before anything commits. An artifact's versions are all
// reviews or none, and reviews are plaintext only.

// ReviewGuard guards a new review version (api.ReviewPublish).
type ReviewGuard struct {
	ExpectCurrent int
	Supersede     bool
}

// reviewArchiveWork bounds the decompressed work of a review archive: its
// two members and their tar framing.
const reviewArchiveWork = 10 << 20

// reviewExtraction admits exactly guide.json and change.diff, each within
// its own limit, before any body is read.
func (s *publisher) reviewExtraction() extraction {
	return extraction{
		maxFiles: 2, maxBytes: review.GuideBytes + review.DiffBytes, readLimit: reviewArchiveWork,
		admit: func(path string, size int64) error {
			switch {
			case path == review.GuideMember && size <= review.GuideBytes, path == review.DiffMember && size <= review.DiffBytes:
				return nil
			case path == review.GuideMember || path == review.DiffMember:
				return apperr.TooLarge("%s is larger than its limit (guide.json %d bytes, change.diff %d bytes)", path, review.GuideBytes, review.DiffBytes)
			}
			return apperr.Invalid("a review holds only guide.json and change.diff at its root; found another file")
		},
	}
}

// checkReviewContent refuses what a review can't be: end-to-end encrypted
// (the server checks anchors and quotes code, so it reads both files), a
// single-page app, or given an entry page.
func checkReviewContent(c Content) error {
	if c.Kind != domain.KindReview {
		if c.Review != nil {
			return apperr.Invalid("review options are for kind review only")
		}
		return nil
	}
	switch {
	case c.E2E != nil:
		return apperr.Invalid("review guides can't be end-to-end encrypted: the server checks and quotes the change, and responses are stored in plaintext")
	case c.SPA || c.Entry != "":
		return apperr.Invalid("a review has no entry page or SPA fallback")
	}
	return nil
}

// checkReviewSettings refuses viewer settings a review doesn't have:
// comments go through the review itself, and its two files are not browsed.
func checkReviewSettings(feedback, browseFiles, spa bool) error {
	switch {
	case feedback:
		return apperr.Invalid("viewer feedback is not available for review guides; reviewers respond on the review page")
	case browseFiles:
		return apperr.Invalid("file browsing is not available for review guides")
	case spa:
		return apperr.Invalid("SPA fallback is not available for review guides")
	}
	return nil
}

// materializeReview stores a review version's two members after checking
// them together: the guide against the exact diff bytes.
func (s *publisher) materializeReview(ctx context.Context, f io.Reader, attempt *publication) ([]store.File, error) {
	files, err := s.extractBundle(f, attempt, s.reviewExtraction())
	if err != nil {
		return nil, err
	}
	if len(files) != 2 {
		return nil, apperr.Invalid("a review needs both guide.json and change.diff")
	}
	var guide, diff *store.File
	for i := range files {
		switch files[i].Path {
		case review.GuideMember:
			files[i].ContentType = reviewGuideType
			guide = &files[i]
		case review.DiffMember:
			files[i].ContentType = reviewDiffType
			diff = &files[i]
		}
	}
	if guide == nil || diff == nil {
		return nil, apperr.Invalid("a review needs both guide.json and change.diff")
	}
	if _, err := s.review.guides.load(ctx, guide.Blob, diff.Blob, s.readReviewMembers); err != nil {
		return nil, err
	}
	return files, nil
}

// The two members' stored types: served only as typed downloads.
const (
	reviewGuideType = "application/json"
	reviewDiffType  = "text/plain; charset=utf-8"
)

// readReviewMembers reads and checks a review's members, bounded.
func (s *core) readReviewMembers(guideBlob, diffBlob string) (*review.Checked, error) {
	read := func(sum string, limit int64) ([]byte, error) {
		fh, err := s.blobs.Open(sum)
		if err != nil {
			return nil, apperr.Internal(err)
		}
		defer fh.Close()
		b, err := io.ReadAll(io.LimitReader(fh, limit+1))
		if err != nil {
			return nil, apperr.Internal(err)
		}
		return b, nil
	}
	g, err := read(guideBlob, review.GuideBytes)
	if err != nil {
		return nil, err
	}
	d, err := read(diffBlob, review.DiffBytes)
	if err != nil {
		return nil, err
	}
	c, err := review.Check(g, d)
	if err != nil {
		return nil, reviewInvalid(err)
	}
	return c, nil
}

// reviewInvalid turns a refused guide into a client error that names the
// first problems, as `redrop review check` would print them.
func reviewInvalid(err error) error {
	var re *review.Error
	if !errors.As(err, &re) {
		return apperr.Invalid("invalid review guide")
	}
	lines := make([]string, 0, 5)
	for i, p := range re.Problems {
		if i == 5 {
			break
		}
		lines = append(lines, p.String())
	}
	msg := "invalid review guide: " + strings.Join(lines, "; ")
	if re.Total > len(lines) {
		msg += fmt.Sprintf(" (%d problems in all; run redrop review check)", re.Total)
	}
	return apperr.Invalid("%s", msg)
}

// preflightReviewVersion refuses a review publication the commit would
// refuse, before any archive work: the same checks run again in the
// commit's transaction.
func (s *publisher) preflightReviewVersion(ctx context.Context, a *store.Artifact, c Content) error {
	if c.Kind != domain.KindReview {
		if a.Kind == domain.KindReview {
			return reviewClassErr(c.Kind)
		}
		return nil
	}
	if a.Kind != domain.KindReview {
		return reviewClassErr(c.Kind)
	}
	if c.Review == nil || c.Review.ExpectCurrent < 1 {
		return apperr.Invalid("a new review version needs review.expected_current_version, the version you read as current")
	}
	if c.Review.ExpectCurrent != a.CurrentVersion {
		return mapStore(store.ErrStaleVersion)
	}
	r, err := s.db.Reviews().ReviewRound(ctx, a.ID, a.CurrentVersion)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil
		}
		return apperr.Internal(err)
	}
	switch {
	case r.State == domain.ReviewOpen && !c.Review.Supersede:
		return mapStore(store.ErrReviewOpen)
	case r.State == domain.ReviewFinished && c.Review.Supersede:
		return mapStore(store.ErrReviewFinished)
	}
	return nil
}

func reviewClassErr(kind domain.Kind) error {
	if kind == domain.KindReview {
		return apperr.Conflict("this artifact is not a review guide; publish the review as a new artifact").WithCode(api.CodeNotReview)
	}
	return apperr.Conflict("this artifact is a review guide; its versions are reviews only (redrop review publish)").WithCode(api.CodeNotReview)
}
