package accounts

import (
	"context"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/pkg/api"
)

// Tests for requests whose caller was authenticated before an administrator
// or a password reset changed the account: the later write must not undo
// the change.

// revocationLog records what the service reports as revoked.
type revocationLog struct {
	mu     sync.Mutex
	tokens []string
	users  []string
}

func (r *revocationLog) EndUser(id string) { r.mu.Lock(); r.users = append(r.users, id); r.mu.Unlock() }
func (r *revocationLog) EndToken(id string) {
	r.mu.Lock()
	r.tokens = append(r.tokens, id)
	r.mu.Unlock()
}

func (r *revocationLog) endedTokens() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]string(nil), r.tokens...)
}

// signedIn signs a user in and mints an API token for them.
func signedIn(t *testing.T, s *Service, username, password string) (*Session, NewToken) {
	t.Helper()
	sess, err := s.Login(context.Background(), "192.0.2.1", username, password, "")
	if err != nil {
		t.Fatal(err)
	}
	tok, err := s.CreateToken(context.Background(), sess.Principal, "cli", "")
	if err != nil {
		t.Fatal(err)
	}
	return sess, tok
}

// A display name change by a caller authenticated before a suspension or a
// demotion leaves the suspension and the demotion in place.
func TestDisplayNameKeepsLaterSuspensionAndDemotion(t *testing.T) {
	s, _ := newTestService(t)
	ctx := context.Background()
	root := addUser(t, s, "root", "root-password-123", api.RoleAdmin)
	addUser(t, s, "member", "member-password-123", api.RoleUser)
	addUser(t, s, "deputy", "deputy-password-123", api.RoleAdmin)
	admin := &Principal{user: root, method: MethodPassword}

	sess, tok := signedIn(t, s, "member", "member-password-123")
	held, err := s.AuthenticateSession(ctx, sess.Secret)
	if err != nil {
		t.Fatal(err)
	}
	yes := true
	if _, err := s.Administration().UpdateUser(ctx, admin, held.UserID(), UserPatch{Disabled: &yes}); err != nil {
		t.Fatal(err)
	}
	s.UpdateDisplayName(ctx, held, "renamed")
	if u, _ := s.db.Users().UserByID(ctx, held.UserID()); !u.Disabled {
		t.Fatal("the held display name change re-enabled a suspended account")
	}
	if _, err := s.AuthenticateToken(ctx, tok.Secret); err == nil {
		t.Fatal("a suspended account's API token works again")
	}
	if _, err := s.Login(ctx, "192.0.2.2", "member", "member-password-123", ""); err == nil {
		t.Fatal("a suspended account can sign in again")
	}

	dsess, _ := signedIn(t, s, "deputy", "deputy-password-123")
	dheld, err := s.AuthenticateSession(ctx, dsess.Secret)
	if err != nil {
		t.Fatal(err)
	}
	role := api.RoleUser
	if _, err := s.Administration().UpdateUser(ctx, admin, dheld.UserID(), UserPatch{Role: &role}); err != nil {
		t.Fatal(err)
	}
	s.UpdateDisplayName(ctx, dheld, "renamed")
	if u, _ := s.db.Users().UserByID(ctx, dheld.UserID()); u.Role != api.RoleUser {
		t.Fatalf("the held display name change restored role %q", u.Role)
	}
}

// Display name changes racing a suspension never undo it.
func TestDisplayNameRaceKeepsSuspension(t *testing.T) {
	for trial := range 10 {
		s, _ := newTestService(t)
		ctx := context.Background()
		addUser(t, s, "root", "root-password-123", api.RoleAdmin)
		m := addUser(t, s, "member", "member-password-123", api.RoleUser)
		sess, tok := signedIn(t, s, "member", "member-password-123")
		var stop atomic.Bool
		var wg sync.WaitGroup
		for range 4 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for !stop.Load() {
					if p, err := s.AuthenticateSession(ctx, sess.Secret); err == nil {
						s.UpdateDisplayName(ctx, p, "x")
					}
				}
			}()
		}
		// What a suspension does to the row and the sessions.
		if _, err := s.db.DB.ExecContext(ctx, `UPDATE users SET disabled = 1 WHERE id = ?`, m.ID); err != nil {
			t.Fatal(err)
		}
		if _, err := s.db.DB.ExecContext(ctx, `DELETE FROM sessions WHERE user_id = ?`, m.ID); err != nil {
			t.Fatal(err)
		}
		stop.Store(true)
		wg.Wait()
		if _, err := s.AuthenticateToken(ctx, tok.Secret); err == nil {
			t.Fatalf("trial %d: a concurrent display name change undid the suspension", trial)
		}
	}
}

// resetVia redeems an administrator's reset link for u.
func resetVia(t *testing.T, s *Service, adminID, userID, password string) {
	t.Helper()
	link, err := s.Administration().CreateResetLink(context.Background(), adminID, userID, false)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.ResetPassword(context.Background(), "192.0.2.9", link.URL[strings.LastIndex(link.URL, "/")+1:], password); err != nil {
		t.Fatal(err)
	}
}

// A password change whose caller authenticated before a reset is checked
// against the password as it is now, so it cannot take the account back.
func TestHeldPasswordChangeCannotUndoReset(t *testing.T) {
	s, _ := newTestService(t)
	ctx := context.Background()
	root := addUser(t, s, "root", "root-password-123", api.RoleAdmin)
	v := addUser(t, s, "member", "old-password-123", api.RoleUser)
	sess, _ := signedIn(t, s, "member", "old-password-123")
	held, err := s.AuthenticateSession(ctx, sess.Secret)
	if err != nil {
		t.Fatal(err)
	}
	resetVia(t, s, root.ID, v.ID, "recovered-password-123")
	if err := s.ChangePassword(ctx, held, "old-password-123", "taken-back-password-1"); err == nil {
		t.Fatal("a held password change succeeded after a reset")
	}
	if _, err := s.Login(ctx, "192.0.2.3", "member", "taken-back-password-1", ""); err == nil {
		t.Fatal("the held password change took the account back")
	}
	if _, err := s.Login(ctx, "192.0.2.4", "member", "recovered-password-123", ""); err != nil {
		t.Fatalf("the reset password stopped working: %v", err)
	}
}

// Of concurrent password changes that all knew the current password, one
// succeeds; the others find it changed and are refused.
func TestConcurrentPasswordChangesOneWins(t *testing.T) {
	s, _ := newTestService(t)
	ctx := context.Background()
	addUser(t, s, "member", "old-password-123", api.RoleUser)
	sess, _ := signedIn(t, s, "member", "old-password-123")
	const n = 4
	var wins atomic.Int32
	var wg sync.WaitGroup
	for i := range n {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := s.ChangePassword(ctx, sess.Principal, "old-password-123", "new-password-12"+string(rune('a'+i))); err == nil {
				wins.Add(1)
			} else if !apperr.Is(err, apperr.KindUnauthorized) {
				t.Errorf("losing change: %v", err)
			}
		}()
	}
	wg.Wait()
	if got := wins.Load(); got != 1 {
		t.Fatalf("%d of %d concurrent password changes succeeded", got, n)
	}
}

// A password reset revokes every API token of the account, and tells the
// tunnel registry, so connections made with them end too.
func TestResetRevokesAPITokens(t *testing.T) {
	s, _ := newTestService(t)
	ctx := context.Background()
	log := &revocationLog{}
	s.revocations = log
	root := addUser(t, s, "root", "root-password-123", api.RoleAdmin)
	v := addUser(t, s, "member", "old-password-123", api.RoleUser)
	_, tok := signedIn(t, s, "member", "old-password-123")
	_, other := signedIn(t, s, "root", "root-password-123")
	resetVia(t, s, root.ID, v.ID, "recovered-password-123")
	if _, err := s.AuthenticateToken(ctx, tok.Secret); err == nil {
		t.Fatal("an API token survived the password reset")
	}
	if got := log.endedTokens(); len(got) != 1 || got[0] != tok.Token.ID {
		t.Fatalf("revoked tokens reported: %v, want [%s]", got, tok.Token.ID)
	}
	if _, err := s.AuthenticateToken(ctx, other.Secret); err != nil {
		t.Fatalf("another account's token was revoked: %v", err)
	}
}

// A password change revokes every API token and ends the other sessions,
// keeping the session that made the change.
func TestPasswordChangeRevokesAPITokens(t *testing.T) {
	s, _ := newTestService(t)
	ctx := context.Background()
	log := &revocationLog{}
	s.revocations = log
	addUser(t, s, "member", "old-password-123", api.RoleUser)
	sess, tok := signedIn(t, s, "member", "old-password-123")
	elsewhere, _ := signedIn(t, s, "member", "old-password-123")
	if err := s.ChangePassword(ctx, sess.Principal, "old-password-123", "new-password-123"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AuthenticateToken(ctx, tok.Secret); err == nil {
		t.Fatal("an API token survived the password change")
	}
	if len(log.endedTokens()) != 2 {
		t.Fatalf("revoked tokens reported: %v, want both", log.endedTokens())
	}
	if _, err := s.AuthenticateSession(ctx, elsewhere.Secret); err == nil {
		t.Fatal("another session survived the password change")
	}
	if _, err := s.AuthenticateSession(ctx, sess.Secret); err != nil {
		t.Fatalf("the changing session ended: %v", err)
	}
}

// Single sign-on starts, which any page can make a browser send, never
// spend the network's password sign-in attempts; a start for a provider
// that does not exist is not charged at all.
func TestSSOStartsDoNotSpendPasswordSignIns(t *testing.T) {
	s, _ := newTestService(t)
	ctx := context.Background()
	addUser(t, s, "member", "member-password-123", api.RoleUser)
	const network = "198.51.100.7"
	for range 60 {
		if _, err := s.BeginSSO(ctx, network, "missing", SSOLogin, nil, ""); apperr.Is(err, apperr.KindRateLimited) {
			t.Fatal("starts for an unknown provider were rate limited")
		}
	}
	if _, err := s.Login(ctx, network, "member", "member-password-123", ""); err != nil {
		t.Fatalf("password sign-in after single sign-on starts: %v", err)
	}
}
