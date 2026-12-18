package client

import (
	"archive/tar"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"slices"
	"strconv"
	"strings"

	"github.com/mrRedSun/redrop/internal/review"
	"github.com/mrRedSun/redrop/pkg/api"
)

// Review guides (DESIGN.md "Review guides"): a guide.json written for one
// change.diff, published as kind review, and the owner's reads of what the
// reviewer answered. Reviewer text is untrusted.

// ReviewFiles are a review's two members, read once. The same bytes are
// checked, packed and uploaded; nothing is normalized.
type ReviewFiles struct {
	Guide []byte
	Diff  []byte
}

// ReadReviewFiles reads guide.json's and change.diff's bytes from two
// regular files (symlinks followed, pipes and devices refused), each within
// its limit.
func ReadReviewFiles(guidePath, diffPath string) (ReviewFiles, error) {
	g, err := readBounded(guidePath, review.GuideBytes)
	if err != nil {
		return ReviewFiles{}, err
	}
	d, err := readBounded(diffPath, review.DiffBytes)
	if err != nil {
		return ReviewFiles{}, err
	}
	return ReviewFiles{Guide: g, Diff: d}, nil
}

func readBounded(name string, limit int64) ([]byte, error) {
	f, err := openSingleSource(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > limit {
		return nil, usageErrorf("%s is larger than %d bytes", name, limit)
	}
	return b, nil
}

// Check validates the files as the server will.
func (f ReviewFiles) Check() (*review.Checked, error) { return review.Check(f.Guide, f.Diff) }

// SecretPaths lists the change's files whose path names a conventional
// secret (redrop share's rule: .env, private keys, .ssh/ and so on), on
// either side. A name rule can't see secrets inside ordinary files.
func SecretPaths(d *review.Diff) []string {
	var out []string
	for _, f := range d.Files {
		for _, p := range []string{f.OldPath, f.NewPath} {
			if p != "" && secretPath(p) && !slices.Contains(out, p) {
				out = append(out, p)
			}
		}
	}
	return out
}

func secretPath(p string) bool {
	if secretEntryName(p, false) {
		return true
	}
	for dir := path.Dir(p); dir != "." && dir != "/"; dir = path.Dir(dir) {
		if secretEntryName(dir, true) {
			return true
		}
	}
	return false
}

// packReview writes the review archive (guide.json, then change.diff) to a
// private temporary file and returns its path.
func packReview(f ReviewFiles) (string, func(), error) {
	tmp, err := os.CreateTemp("", "redrop-review-*.tar.gz")
	if err != nil {
		return "", nil, err
	}
	cleanup := func() { os.Remove(tmp.Name()) }
	err = writeTarGzip(tmp, func(tw *tar.Writer) error {
		if _, err := addBundleFile(tw, review.GuideMember, bytes.NewReader(f.Guide), int64(len(f.Guide))); err != nil {
			return err
		}
		_, err := addBundleFile(tw, review.DiffMember, bytes.NewReader(f.Diff), int64(len(f.Diff)))
		return err
	})
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		cleanup()
		return "", nil, err
	}
	return tmp.Name(), cleanup, nil
}

// ErrNoReviewSupport means the server predates review guides.
var ErrNoReviewSupport = errors.New("this redrop server does not support review guides; update the server")

// SupportsReviews checks the server's capability before any code is sent.
func (c *Client) SupportsReviews(ctx context.Context) error {
	v, err := c.ServerVersion(ctx)
	if err != nil {
		return err
	}
	if !slices.Contains(v.Capabilities, api.CapabilityReview) {
		return ErrNoReviewSupport
	}
	return nil
}

// ReviewOptions are a new review artifact's settings.
type ReviewOptions struct {
	Title       string
	TTL         string
	Password    string
	MaxViews    int
	OldVersions bool
	Note        string
}

// PublishReview publishes files as a new review artifact.
func (c *Client) PublishReview(ctx context.Context, files ReviewFiles, opts ReviewOptions) (*api.Artifact, error) {
	req, cleanup, err := c.uploadReview(ctx, files, UploadTarget{})
	if err != nil {
		return nil, err
	}
	defer cleanup()
	req.Note = opts.Note
	return c.CreateArtifact(ctx, &api.CreateArtifactRequest{
		PublishRequest: req, Title: opts.Title, TTL: opts.TTL, Password: opts.Password, MaxViews: opts.MaxViews, OldVersions: opts.OldVersions,
	})
}

// PublishReviewVersion publishes files as the next round of review artifact
// id. It is refused unless expectCurrent is still the current version, and,
// while the current round is open, unless supersede is set.
func (c *Client) PublishReviewVersion(ctx context.Context, id string, files ReviewFiles, expectCurrent int, supersede bool, note string) (*api.Artifact, error) {
	req, cleanup, err := c.uploadReview(ctx, files, UploadTarget{ArtifactID: id})
	if err != nil {
		return nil, err
	}
	defer cleanup()
	req.Note = note
	req.Review = &api.ReviewPublish{ExpectedCurrentVersion: expectCurrent, Supersede: supersede}
	return c.CreateVersion(ctx, id, &req)
}

func (c *Client) uploadReview(ctx context.Context, files ReviewFiles, target UploadTarget) (api.PublishRequest, func(), error) {
	archive, cleanup, err := packReview(files)
	if err != nil {
		return api.PublishRequest{}, nil, err
	}
	uploadID, sum, err := c.UploadFileFor(ctx, archive, target, nil)
	if err != nil {
		cleanup()
		return api.PublishRequest{}, nil, err
	}
	return api.PublishRequest{UploadID: uploadID, SHA256: sum, Kind: api.KindReview, Filename: "review.tar.gz"}, cleanup, nil
}

func reviewPath(id, rest string, q url.Values) string {
	p := "/api/v1/artifacts/" + esc(id) + "/review/" + rest
	if len(q) > 0 {
		p += "?" + q.Encode()
	}
	return p
}

func versionQuery(version int) url.Values {
	q := url.Values{}
	if version > 0 {
		q.Set("version", strconv.Itoa(version))
	}
	return q
}

// ReviewStatus returns a round's state and counts (version 0: the current one).
func (c *Client) ReviewStatus(ctx context.Context, id string, version int) (*api.ReviewStatus, error) {
	var out api.ReviewStatus
	return &out, c.do(ctx, http.MethodGet, reviewPath(id, "status", versionQuery(version)), nil, &out)
}

// ReviewEvents returns committed responses after after; with wait > 0 the
// server holds the request up to that many seconds for one.
func (c *Client) ReviewEvents(ctx context.Context, id string, version, after, wait int) (*api.ReviewEventPage, error) {
	q := versionQuery(version)
	q.Set("after", strconv.Itoa(after))
	if wait > 0 {
		q.Set("wait", strconv.Itoa(wait))
	}
	var out api.ReviewEventPage
	return &out, c.do(ctx, http.MethodGet, reviewPath(id, "events", q), nil, &out)
}

// ReviewSummary returns a round folded and joined to its guide.
func (c *Client) ReviewSummary(ctx context.Context, id string, version int, withResolved bool) (*api.ReviewSummary, error) {
	q := versionQuery(version)
	if withResolved {
		q.Set("resolved", "true")
	}
	var out api.ReviewSummary
	return &out, c.do(ctx, http.MethodGet, reviewPath(id, "summary", q), nil, &out)
}

// ResolveReviewComment resolves a comment of a finished round, or clears that.
func (c *Client) ResolveReviewComment(ctx context.Context, id string, version int, commentID string, resolved bool) (*api.ReviewResolution, error) {
	if version < 1 {
		return nil, usageErrorf("resolving a comment needs its version")
	}
	var out api.ReviewResolution
	err := c.do(ctx, http.MethodPatch, reviewPath(id, "comments/"+esc(commentID), versionQuery(version)), &api.ResolveReviewCommentRequest{Resolved: resolved}, &out)
	return &out, err
}

// ErrorCode is an API error's machine-readable code (its problem title), or "".
func ErrorCode(err error) string {
	var e *Error
	if errors.As(err, &e) && strings.Contains(e.Title, "_") {
		return e.Title
	}
	return ""
}

// ReviewCursor is a resumable position in one round's responses: the last
// processed sequence number of one version of one artifact.
type ReviewCursor struct {
	ID      string
	Version int
	Seq     int
}

func (c ReviewCursor) String() string { return fmt.Sprintf("%s:%d:%d", c.ID, c.Version, c.Seq) }

// ParseReviewCursor reads "<artifact-id>:<version>:<seq>" with decimal
// numbers in canonical form.
func ParseReviewCursor(s string) (ReviewCursor, error) {
	parts := strings.Split(s, ":")
	if len(parts) != 3 || parts[0] == "" {
		return ReviewCursor{}, usageErrorf("a cursor is <artifact-id>:<version>:<seq>, as redrop review wait prints it")
	}
	version, err1 := strconv.Atoi(parts[1])
	seq, err2 := strconv.Atoi(parts[2])
	if err1 != nil || err2 != nil || version < 1 || seq < 0 || parts[1] != strconv.Itoa(version) || parts[2] != strconv.Itoa(seq) {
		return ReviewCursor{}, usageErrorf("a cursor is <artifact-id>:<version>:<seq> with whole numbers")
	}
	return ReviewCursor{ID: parts[0], Version: version, Seq: seq}, nil
}
