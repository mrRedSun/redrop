package accounts

import (
	"context"
	"testing"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/pkg/api"
)

// Recheck refuses a caller whose session or token is gone or whose account
// was disabled after authentication, and reloads a changed role.
func TestRecheck(t *testing.T) {
	s, _ := newTestService(t)
	ctx := context.Background()
	root := addUser(t, s, "root", "root-password-123", api.RoleAdmin)
	addUser(t, s, "deputy", "deputy-password-123", api.RoleAdmin)
	admin := &Principal{user: root, method: MethodPassword}
	sess, tok := signedIn(t, s, "deputy", "deputy-password-123")
	bySession, err := s.AuthenticateSession(ctx, sess.Secret)
	if err != nil {
		t.Fatal(err)
	}
	byToken, err := s.AuthenticateToken(ctx, tok.Secret)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Recheck(ctx, bySession); err != nil {
		t.Fatalf("unchanged session: %v", err)
	}

	role := api.RoleUser
	if _, err := s.Administration().UpdateUser(ctx, admin, bySession.UserID(), UserPatch{Role: &role}); err != nil {
		t.Fatal(err)
	}
	if !bySession.CanAdmin(false) {
		t.Fatal("precondition: the principal read before the demotion is an admin")
	}
	if err := s.Recheck(ctx, bySession); err != nil || bySession.CanAdmin(false) {
		t.Fatalf("after demotion: err %v, admin %v", err, bySession.CanAdmin(false))
	}

	if err := s.RevokeToken(ctx, bySession, tok.Token.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.Recheck(ctx, byToken); !apperr.Is(err, apperr.KindUnauthorized) {
		t.Fatalf("revoked token: %v", err)
	}
	s.Logout(ctx, sess.Secret)
	if err := s.Recheck(ctx, bySession); !apperr.Is(err, apperr.KindUnauthorized) {
		t.Fatalf("ended session: %v", err)
	}

	sess2, _ := signedIn(t, s, "deputy", "deputy-password-123")
	p2, err := s.AuthenticateSession(ctx, sess2.Secret)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.DB.ExecContext(ctx, `UPDATE users SET disabled = 1 WHERE id = ?`, p2.UserID()); err != nil {
		t.Fatal(err)
	}
	if err := s.Recheck(ctx, p2); !apperr.Is(err, apperr.KindUnauthorized) {
		t.Fatalf("disabled account: %v", err)
	}
}
