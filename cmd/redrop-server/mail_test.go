package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/mrRedSun/redrop/internal/domain"
	"github.com/mrRedSun/redrop/internal/store"
)

func serverMailEnv(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	for k, v := range map[string]string{"REDROP_DATA_DIR": dir, "REDROP_PUBLIC_URL": "http://redrop.example.com", "REDROP_CONTENT_URL": "http://usercontent.example", "REDROP_SMTP_ADDR": "127.0.0.1:1", "REDROP_SMTP_TLS": "plain", "REDROP_SMTP_INSECURE_ALLOW_PLAIN": "true", "REDROP_MAIL_FROM": "share@example.com", "REDROP_NOTIFY_EMAIL": ""} {
		t.Setenv(k, v)
	}
	return dir
}
func TestOfflineInviteQueuesWithoutRunningWorker(t *testing.T) {
	dir := serverMailEnv(t)
	if err := invite([]string{"--email", "recipient@example.com", "--note", "CLI invite"}); err != nil {
		t.Fatal(err)
	}
	s, err := store.Open(filepath.Join(dir, "redrop.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	invites, err := s.OneTime().ListOneTime(t.Context(), store.PurposeInvite)
	if err != nil || len(invites) != 1 {
		t.Fatalf("invite: %v", err)
	}
	row, err := s.Mail().MailByInvite(t.Context(), invites[0].ID)
	if err != nil || row.Status != domain.EmailQueued || row.Attempts != 0 || len(row.Body) != 0 {
		t.Fatalf("offline tool started delivery or stored a body: %v", err)
	}
}

func TestMailUnbounce(t *testing.T) {
	dir := serverMailEnv(t)
	if err := mailUnbounce(nil); err == nil {
		t.Fatal("missing address accepted")
	}
	if err := mailUnbounce([]string{"bad-address"}); err == nil {
		t.Fatal("invalid address accepted")
	}
	s, err := store.Open(filepath.Join(dir, "redrop.db"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.DB.Exec(`INSERT INTO mail_bounced(address,at) VALUES('person@example.com',1)`); err != nil {
		t.Fatal(err)
	}
	s.Close()
	// The domain is matched case-insensitively, as stored.
	if err := mailUnbounce([]string{"person@EXAMPLE.com"}); err != nil {
		t.Fatal(err)
	}
	s, err = store.Open(filepath.Join(dir, "redrop.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	var n int
	if err := s.DB.QueryRow(`SELECT count(*) FROM mail_bounced`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("address still suppressed: %d %v", n, err)
	}
}
func TestMailTestValidationDoesNotOpenDatabase(t *testing.T) {
	dir := serverMailEnv(t)
	if err := mailTest(nil); err == nil {
		t.Fatal("missing --to accepted")
	}
	if err := mailTest([]string{"--to", "bad-address"}); err == nil {
		t.Fatal("invalid recipient accepted")
	}
	t.Setenv("REDROP_SMTP_ADDR", "")
	if err := mailTest([]string{"--to", "recipient@example.com"}); err == nil {
		t.Fatal("mail off accepted")
	}
	if _, err := os.Stat(filepath.Join(dir, "redrop.db")); !os.IsNotExist(err) {
		t.Fatal("mail-test opened/migrated server database")
	}
}
