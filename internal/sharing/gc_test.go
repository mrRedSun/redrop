package sharing

import (
	"archive/tar"
	"context"
	"errors"
	"io/fs"
	"os"
	"strings"
	"testing"
	"time"
)

// blobFile is the on-disk path of a stored blob.
func blobFile(t *testing.T, s *Service, hash string) string {
	t.Helper()
	f, err := s.blobs.Open(hash)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	return f.Name()
}

// putAged stores body and backdates its modification time.
func putAged(t *testing.T, s *Service, body string, at time.Time) string {
	t.Helper()
	h, _, err := s.blobs.Put(strings.NewReader(body), -1)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(blobFile(t, s, h), at, at); err != nil {
		t.Fatal(err)
	}
	return h
}

// CollectGarbage releases the publication slot after its reference snapshot:
// the sweep and its deletions run while a publication holds the slot. A blob
// a publication reuses after the snapshot survives the sweep, and so does a
// blob written within the grace window; old unreferenced blobs go.
func TestCollectGarbageSweepsOutsidePublicationSlot(t *testing.T) {
	s, a := budgetService(t, 2<<20, 4<<20)
	ctx := context.Background()
	body := []byte("published page")
	if _, err := s.Artifacts().Create(ctx, a, budgetContent(t, s, a, budgetArchive(t, []tar.Header{{Name: "index.html", Size: int64(len(body)), Mode: 0o600}}, [][]byte{body})), Settings{}); err != nil {
		t.Fatal(err)
	}
	refs, err := s.db.Artifacts().ReferencedBlobs(ctx)
	if err != nil || len(refs) != 1 {
		t.Fatalf("references = %v, %v", refs, err)
	}
	old := time.Now().Add(-2 * blobGraceAge)
	var referenced string
	for h := range refs {
		referenced = h
		if err := os.Chtimes(blobFile(t, s, h), old, old); err != nil {
			t.Fatal(err)
		}
	}
	orphan := putAged(t, s, "orphan", old)
	reused := putAged(t, s, "reused after the snapshot", old)
	graced := putAged(t, s, "written within the grace window", time.Now().Add(-blobGraceAge/2))

	held := false
	s.afterBlobSnapshot = func() {
		select {
		case s.publication <- struct{}{}: // a publication takes the slot
			held = true
		default:
			t.Error("the snapshot kept the publication slot")
			return
		}
		// The publication reuses an old unreferenced blob.
		if h, _, err := s.blobs.PutTracked(strings.NewReader("reused after the snapshot"), -1, map[string]struct{}{}); err != nil || h != reused {
			t.Errorf("reuse = %s, %v", h, err)
		}
	}
	done := make(chan struct{})
	go func() {
		s.Maintenance().CollectGarbage(ctx)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(30 * time.Second):
		t.Fatal("the sweep waited for the publication slot")
	}
	if !held {
		t.Fatal("hook did not take the slot")
	}
	// Deletion finished while the "publication" still held the slot.
	if _, err := os.Stat(blobFile(t, s, referenced)); err != nil {
		t.Errorf("referenced blob lost: %v", err)
	}
	for name, h := range map[string]string{"reused": reused, "graced": graced} {
		f, err := s.blobs.Open(h)
		if err != nil {
			t.Errorf("%s blob lost: %v", name, err)
			continue
		}
		f.Close()
	}
	if _, err := s.blobs.Open(orphan); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("old orphan kept: %v", err)
	}
	<-s.publication

	// A cancelled collection does nothing, staging cleanup included.
	cctx, cancel := context.WithCancel(ctx)
	cancel()
	s.afterBlobSnapshot = func() { t.Error("cancelled collection swept") }
	s.Maintenance().CollectGarbage(cctx)
}

// While a publication holds the slot, the snapshot waits for it (and gives
// up with its context), so a publication's blobs are never judged before it
// commits or rolls back.
func TestCollectGarbageSnapshotWaitsForPublication(t *testing.T) {
	s, _ := budgetService(t, 2<<20, 4<<20)
	s.publication <- struct{}{}
	defer func() { <-s.publication }()
	s.afterBlobSnapshot = func() { t.Error("snapshot taken during a publication") }
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	s.Maintenance().CollectGarbage(ctx)
}
