package store

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/internal/domain"
	"github.com/mrRedSun/redrop/internal/ids"
)

func TestMailMigrationFromV9(t *testing.T) {
	path := filepath.Join(t.TempDir(), "v9.db")
	old, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	_, err = old.Exec(strings.Join(migrations[:9], ";\n") + `;PRAGMA user_version=9;
 INSERT INTO users(id,username,quota_bytes,created_at) VALUES('u','publisher',0,1);
 INSERT INTO onetime(id,hash,purpose,note,created_at,expires_at) VALUES('i','hash','invite','old note',1,9999999999);
 INSERT INTO artifacts(id,slug,user_id,created_at,updated_at,e2e,e2e_key_check) VALUES('a','amber-otter-quilt-river','u',1,1,1,'check');`)
	old.Close()
	if err != nil {
		t.Fatal(err)
	}
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	rows, err := s.OneTime().ListOneTime(t.Context(), PurposeInvite)
	if err != nil || len(rows) != 1 || rows[0].Email != "" || rows[0].Note != "old note" {
		t.Fatalf("migration changed old invite: %v", err)
	}
	var e2e int
	var check string
	if err := s.DB.QueryRow(`SELECT e2e,e2e_key_check FROM artifacts WHERE id='a'`).Scan(&e2e, &check); err != nil || e2e != 1 || check != "check" {
		t.Fatal("migration changed encryption metadata")
	}
	if len(migrations) < 10 || !strings.Contains(migrations[9], "CREATE TABLE mail_out") {
		t.Fatal("mail migration must follow v9")
	}
}

func TestConcurrentMailAdmissionAndClaim(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "concurrent.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	at := time.Now()
	ctx := context.Background()
	var wg sync.WaitGroup
	errs := make(chan error, 20)
	for range 20 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			o := &OneTime{Role: "user", Email: "to@example.com", ExpiresAt: at.Add(time.Hour)}
			m := &OutgoingMail{To: o.Email}
			errs <- s.Mail().CreateMailedInvite(ctx, o, ids.Hash(ids.Secret()), "same-admin", m, at)
		}()
	}
	wg.Wait()
	close(errs)
	success, limited := 0, 0
	for err := range errs {
		switch {
		case err == nil:
			success++
		case errors.Is(err, ErrMailRate):
			limited++
		default:
			t.Fatal(err)
		}
	}
	if success != 10 || limited != 10 {
		t.Fatalf("admission %d accepted %d limited", success, limited)
	}
	claimed := make(chan string, 10)
	for range 10 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			m, err := s.Mail().ClaimMail(ctx, at.Add(time.Second), time.Minute, 4, mintTestHash)
			if err != nil {
				t.Errorf("claim: %v", err)
				return
			}
			claimed <- m.ID
		}()
	}
	wg.Wait()
	close(claimed)
	seen := map[string]bool{}
	for id := range claimed {
		if seen[id] {
			t.Fatal("duplicate claim")
		}
		seen[id] = true
	}
	if len(seen) != 10 {
		t.Fatal("missing claim")
	}
	if _, err := s.Mail().ClaimMail(ctx, at.Add(time.Second), time.Minute, 4, mintTestHash); !errors.Is(err, ErrNotFound) {
		t.Fatal("claimed sending row")
	}
	if err := s.Mail().RecoverMail(ctx); err != nil {
		t.Fatal(err)
	}
	m, err := s.Mail().ClaimMail(ctx, at.Add(time.Second), time.Minute, 4, mintTestHash)
	if err != nil || m.Attempts != 2 {
		t.Fatalf("recovery lost attempt count: %v", err)
	}
}

func mintTestHash() string { return ids.Hash(ids.Secret()) }

// H-1: claiming an invite row replaces the invite's hash, in the same
// transaction, with the hash the caller minted, and fills in what the email
// needs. A row with a body for an invite never exists.
func TestClaimRotatesInviteHash(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "rotate.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	ctx := t.Context()
	at := time.Now()
	o := &OneTime{Role: "admin", Note: "welcome", Email: "to@example.com", ExpiresAt: at.Add(time.Hour)}
	if err := s.Mail().CreateMailedInvite(ctx, o, "placeholder", "actor", &OutgoingMail{To: o.Email, Inviter: "Ada", Body: []byte("never stored")}, at); err != nil {
		t.Fatal(err)
	}
	if row, err := s.Mail().MailByInvite(ctx, o.ID); err != nil || len(row.Body) != 0 || row.Inviter != "Ada" || row.Kind != "invite" {
		t.Fatalf("invite row: %+v %v", row, err)
	}
	secret := ids.Secret()
	m, err := s.Mail().ClaimMail(ctx, at.Add(time.Second), time.Minute, 4, func() string { return ids.Hash(secret) })
	if err != nil {
		t.Fatal(err)
	}
	if m.Note != "welcome" || m.Role != "admin" || !m.Expires.Equal(o.ExpiresAt.Truncate(time.Second)) || m.Inviter != "Ada" {
		t.Fatalf("claimed invite details: %+v", m)
	}
	if _, err := s.OneTime().OneTimeByHash(ctx, PurposeInvite, ids.Hash(secret)); err != nil {
		t.Fatal("claim did not install the minted hash")
	}
	if _, err := s.OneTime().OneTimeByHash(ctx, PurposeInvite, "placeholder"); err == nil {
		t.Fatal("the placeholder hash still works")
	}
}

// m-B: the bounce list can be cleared.
func TestUnbounceMail(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "unbounce.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	ctx := t.Context()
	if _, err := s.DB.Exec(`INSERT INTO mail_bounced(address,at) VALUES('to@example.com',1)`); err != nil {
		t.Fatal(err)
	}
	if removed, err := s.Mail().UnbounceMail(ctx, "to@example.com"); err != nil || !removed {
		t.Fatal(removed, err)
	}
	if removed, err := s.Mail().UnbounceMail(ctx, "to@example.com"); err != nil || removed {
		t.Fatal("second unbounce reported a removal", err)
	}
}

func TestExpiredInviteMailIsCancelled(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "cleanup.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	at := time.Now()
	ctx := t.Context()
	o := &OneTime{Role: "user", ExpiresAt: at.Add(time.Minute)}
	m := &OutgoingMail{To: "to@example.com"}
	if err := s.Mail().CreateMailedInvite(ctx, o, "hash", "actor", m, at); err != nil {
		t.Fatal(err)
	}
	if err := s.Mail().CleanupMail(ctx, at.Add(2*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Mail().ClaimMail(ctx, at.Add(2*time.Minute), time.Minute, 4, func() string { t.Fatal("rotated an expired invite"); return "" }); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired invite sent: %v", err)
	}
	row, err := s.Mail().MailByInvite(ctx, o.ID)
	if err != nil || row.Status != domain.EmailFailed {
		t.Fatal("empty claim rolled back expired-mail cancellation")
	}
	if d, err := s.Mail().MailDelay(ctx, at.Add(2*time.Minute), time.Minute); err != nil || d != time.Minute {
		t.Fatal("expired row caused a busy poll")
	}
	if err := s.Mail().ResendInviteMail(ctx, o.ID, "actor", at.Add(2*time.Minute)); !errors.Is(err, ErrLinkUsed) {
		t.Fatalf("expired invite resend: %v", err)
	}
}
