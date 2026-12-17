package sharing

import "github.com/mrRedSun/redrop/internal/config"

// reviewState is the in-memory side of review guides: the checked guides of
// active review versions, the folds of recently used rounds, and the owner
// long polls waiting on rounds. All of it is a cache or a wait; the database
// stays the record.
type reviewState struct {
	guides *reviewGuideCache
	folds  *reviewFolds
	waits  *reviewWaits
}

func newReviewState(cfg config.Review) *reviewState {
	return &reviewState{
		guides: newReviewGuideCache(reviewCacheBytes),
		folds:  newReviewFolds(reviewFoldBytes),
		waits:  newReviewWaits(max(cfg.MaxWaits, 1), max(cfg.MaxWaitsPerUser, 1), max(cfg.MaxWaitsPerArtifact, 1)),
	}
}
