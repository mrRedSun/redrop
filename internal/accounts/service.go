// Package accounts implements users, sessions, API tokens, invites, password
// resets, TOTP, and single sign-on. It is transport-agnostic: HTTP handlers
// call it and translate apperr kinds into responses.
package accounts

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/internal/config"
	"github.com/mrRedSun/redrop/internal/ids"
	"github.com/mrRedSun/redrop/internal/mail"
	"github.com/mrRedSun/redrop/internal/security"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/pkg/api"
)

// Authentication methods recorded on sessions.
const (
	MethodPassword = "password"
	MethodOIDC     = "oidc"
	MethodToken    = "token"
)

const (
	SessionTTL  = 30 * 24 * time.Hour
	TokenPrefix = "rdp_"
	ResetTTL    = 24 * time.Hour
	setupTTL    = 24 * time.Hour
	InviteTTL   = 7 * 24 * time.Hour
)

// Principal is an authenticated caller. It is opaque to transports: they
// read identity through accessors and pass it back to the services.
type Principal struct {
	user        *store.User
	method      string
	sessionHash string       // set for dashboard sessions
	token       *store.Token // set for API tokens
}

func (p *Principal) UserID() string    { return p.user.ID }
func (p *Principal) Username() string  { return p.user.Username }
func (p *Principal) QuotaBytes() int64 { return p.user.QuotaBytes }
func (p *Principal) Method() string    { return p.method }
func (p *Principal) IsToken() bool     { return p.method == MethodToken }

// Token returns the API token's ID and name ("" for dashboard sessions).
func (p *Principal) Token() (id, name string) {
	if p.token == nil {
		return "", ""
	}
	return p.token.ID, p.token.Name
}

// TokenExpiresAt is when the API token stops working (nil for no expiry and
// for dashboard sessions).
func (p *Principal) TokenExpiresAt() *time.Time {
	if p.token == nil {
		return nil
	}
	return p.token.ExpiresAt
}

// CanAdmin reports whether admin operations are allowed for this principal.
func (p *Principal) CanAdmin(requireSSO bool) bool {
	if p.user.Role != api.RoleAdmin || p.IsToken() {
		return false
	}
	return !requireSSO || p.method == MethodOIDC
}

// Session is a newly created dashboard session; Secret goes in the cookie.
type Session struct {
	Secret    string
	ExpiresAt time.Time
	Principal *Principal
}

type Service struct {
	db  *store.Store
	cfg *config.Config
	log *slog.Logger

	now func() time.Time // the clock; tests replace it

	loginLimiter   *security.Limiter // per client network + username
	loginIPLimiter *security.Limiter // per client network
	ssoLimiter     *security.Limiter // per client network, single sign-on starts
	linkLimiter    *security.Limiter // per client network, unauthenticated link lookups
	accountBackoff *security.Backoff // per username, from any network
	totpLimiter    *security.Limiter // wrong authenticator codes per user
	stateSigner    *security.Signer  // SSO state

	ssoMu     sync.Mutex
	providers map[string]*provider

	limiters *security.Limiters // owns every Limiter above; Close stops them

	revocations Revocations // told about disabled users and deleted tokens

	// mail sends invite emails (WithMailer); nil = mail is off and invite
	// emails are refused up front.
	mail *mail.Queue
}

// Option wires an optional collaborator at construction.
type Option func(*Service)

// WithMailer sends invite emails through q. Without it mail is off.
func WithMailer(q *mail.Queue) Option { return func(s *Service) { s.mail = q } }

// WithRevocations tells r about disabled users and deleted tokens. Without
// it nothing is told.
func WithRevocations(r Revocations) Option { return func(s *Service) { s.revocations = r } }

// maxLimiterKeys bounds each rate limiter's table. A key costs at most about
// 200 bytes (keys over 64 bytes are hashed), so a full limiter holds about
// 10 MiB. The per-network tables evict their oldest entry when full: the
// account backoff bounds guessing on its own. The authenticator-code
// ceiling refuses instead: it is the only bound on code guesses, and only an
// account's correct password creates its key.
const maxLimiterKeys = 50_000

// Sign-in attempts per account, whatever network they come from: five in a
// row, then each one waits twice as long as the one before, from one second
// up to 15 minutes. A successful sign-in starts over, and so does a day
// without attempts. The table is fixed (65,536 slots, about 1.5 MiB).
const (
	accountFreeAttempts = 5
	accountBaseDelay    = time.Second
	accountMaxDelay     = 15 * time.Minute
	accountForget       = 24 * time.Hour
	accountSlots        = 1 << 16
)

// totpFailuresPerHour is how many wrong authenticator codes an account takes
// per hour, at sign-in and when turning the authenticator off.
const totpFailuresPerHour = 5

func New(db *store.Store, cfg *config.Config, secret []byte, log *slog.Logger, opts ...Option) *Service {
	return newService(db, cfg, secret, log, time.Now, opts...)
}

func newService(db *store.Store, cfg *config.Config, secret []byte, log *slog.Logger, now func() time.Time, opts ...Option) *Service {
	lim := security.NewLimiters(now)
	s := &Service{
		db: db, cfg: cfg, log: log, now: now,
		stateSigner:    security.NewSigner(secret, "oidc-state"),
		limiters:       lim,
		loginLimiter:   lim.New(5, 5*time.Minute, maxLimiterKeys, security.EvictOldest),
		loginIPLimiter: lim.New(30, 15*time.Minute, maxLimiterKeys, security.EvictOldest),
		ssoLimiter:     lim.New(30, 15*time.Minute, maxLimiterKeys, security.EvictOldest),
		linkLimiter:    lim.New(60, 10*time.Minute, maxLimiterKeys, security.EvictOldest),
		accountBackoff: security.NewBackoff(accountSlots, accountFreeAttempts, accountBaseDelay, accountMaxDelay, accountForget, now),
		totpLimiter:    lim.New(totpFailuresPerHour, time.Hour, maxLimiterKeys, security.RefuseNew),
		revocations:    noRevocations{},
	}
	for _, o := range opts {
		o(s)
	}
	s.initProviders()
	return s
}

// Close stops the rate limiters' background sweepers. The service stays
// usable; call it once requests have drained, at shutdown.
func (s *Service) Close() { s.limiters.Close() }

// --- authentication ---

// AuthenticateToken resolves an "rdp_…" bearer token.
func (s *Service) AuthenticateToken(ctx context.Context, raw string) (*Principal, error) {
	raw = strings.TrimSpace(raw)
	if !strings.HasPrefix(raw, TokenPrefix) {
		return nil, apperr.Unauthorized("malformed API token")
	}
	t, err := s.db.Users().TokenByHash(ctx, ids.Hash(raw))
	if err != nil {
		return nil, apperr.Unauthorized("invalid or expired API token")
	}
	u, err := s.activeUser(ctx, t.UserID)
	if err != nil {
		return nil, err
	}
	s.db.Users().TouchToken(ctx, t.ID)
	return &Principal{user: u, method: MethodToken, token: t}, nil
}

// AuthenticateSession resolves a session cookie secret.
func (s *Service) AuthenticateSession(ctx context.Context, secret string) (*Principal, error) {
	if secret == "" {
		return nil, apperr.Unauthorized("not signed in")
	}
	hash := ids.Hash(secret)
	se, err := s.db.Users().SessionByHash(ctx, hash)
	if err != nil {
		return nil, apperr.Unauthorized("session expired")
	}
	u, err := s.activeUser(ctx, se.UserID)
	if err != nil {
		return nil, err
	}
	s.db.Users().TouchSession(ctx, hash)
	return &Principal{user: u, method: se.Method, sessionHash: hash}, nil
}

// Recheck confirms that p's session or API token still exists and that its
// account is still active, and reloads the account, so the role and quota
// read afterwards are current. A request body can arrive long after the
// request was authenticated; call it once the body is read, before acting
// on it.
func (s *Service) Recheck(ctx context.Context, p *Principal) error {
	if p.token != nil {
		if _, err := s.db.Users().TokenByID(ctx, p.token.ID); err != nil {
			return apperr.Unauthorized("invalid or expired API token")
		}
	} else if _, err := s.db.Users().SessionByHash(ctx, p.sessionHash); err != nil {
		return apperr.Unauthorized("session expired")
	}
	u, err := s.activeUser(ctx, p.user.ID)
	if err != nil {
		return err
	}
	p.user = u
	return nil
}

func (s *Service) activeUser(ctx context.Context, id string) (*store.User, error) {
	u, err := s.db.Users().UserByID(ctx, id)
	if err != nil || u.Disabled {
		return nil, apperr.Unauthorized("account disabled")
	}
	return u, nil
}

func (s *Service) newSession(ctx context.Context, u *store.User, method string) (*Session, error) {
	secret := ids.Secret()
	if err := s.db.Users().CreateSession(ctx, ids.Hash(secret), u.ID, method, SessionTTL); err != nil {
		return nil, apperr.Internal(err)
	}
	return &Session{Secret: secret, ExpiresAt: time.Now().Add(SessionTTL), Principal: &Principal{user: u, method: method, sessionHash: ids.Hash(secret)}}, nil
}

// wrongLogin is the one answer for an unknown user, a malformed name, a
// disabled account, and a wrong password.
func wrongLogin() error { return apperr.Unauthorized("wrong username or password") }

// Login verifies a password (and TOTP when enabled) and opens a session.
func (s *Service) Login(ctx context.Context, network, username, password, totpCode string) (*Session, error) {
	if !s.cfg.Auth.PasswordLogin {
		return nil, apperr.Forbidden("password login is disabled; use single sign-on")
	}
	// An invalid name can never sign in. Rejecting it before any limiter or
	// database call keeps attacker-sized input out of the limiter tables.
	username, err := normalizeUsername(username)
	if err != nil {
		return nil, wrongLogin()
	}
	if !s.loginIPLimiter.Allow(network) {
		return nil, tooManySignIns(s.loginIPLimiter, network)
	}
	if key := network + "|" + username; !s.loginLimiter.Allow(key) {
		return nil, tooManySignIns(s.loginLimiter, key)
	}
	// The account's backoff applies whether or not the name exists, so it
	// reveals nothing about which accounts do. Every attempt is charged
	// before the password check; only a successful sign-in clears it.
	if ok, wait := s.accountBackoff.Begin(username); !ok {
		return nil, apperr.RateLimited("too many failed sign-in attempts for this account; try again in %s", waitText(wait)).WithRetryAfter(wait)
	}
	u, err := s.db.Users().UserByUsername(ctx, username)
	hash := ""
	if err == nil {
		hash = u.PasswordHash
	}
	// CheckPassword runs even for unknown users to equalize timing.
	if !security.CheckPassword(hash, password) || u == nil || u.Disabled {
		return nil, wrongLogin()
	}
	if u.TOTPEnabled {
		if totpCode == "" {
			return nil, apperr.Unauthorized("enter the code from your authenticator app").WithCode("totp_required")
		}
		switch res, err := s.checkTOTP(ctx, u, totpCode); {
		case err != nil:
			return nil, err
		case res == totpReused:
			return nil, apperr.Unauthorized("that authenticator code was already used; wait for the next one")
		case res != totpValid:
			return nil, apperr.Unauthorized("wrong authenticator code")
		}
	}
	sess, err := s.newSession(ctx, u, MethodPassword)
	if err == nil {
		s.accountBackoff.Reset(username)
	}
	return sess, err
}

// tooManySignIns is a per-network sign-in limit's refusal.
func tooManySignIns(l *security.Limiter, key string) error {
	return apperr.RateLimited("too many sign-in attempts; wait a few minutes").WithRetryAfter(l.Wait(key))
}

// waitText renders a backoff wait for a message, rounded up.
func waitText(d time.Duration) string {
	n, unit := int(math.Ceil(d.Seconds())), "second"
	if d > time.Minute {
		n, unit = int(math.Ceil(d.Minutes())), "minute"
	}
	if n != 1 {
		unit += "s"
	}
	return fmt.Sprintf("%d %s", n, unit)
}

// Logout ends a session (unknown secrets are ignored).
func (s *Service) Logout(ctx context.Context, secret string) {
	if secret != "" {
		s.db.Users().DeleteSession(ctx, ids.Hash(secret))
	}
}

// Me describes the caller, including storage usage.
func (s *Service) Me(ctx context.Context, p *Principal) (Me, error) {
	usage, err := s.db.Users().UserUsage(ctx, p.user.ID)
	if err != nil {
		return Me{}, apperr.Internal(err)
	}
	_, tokenName := p.Token()
	return Me{User: userView(p.user, usage), AuthMethod: p.method, TokenName: tokenName, CanAdmin: p.CanAdmin(s.cfg.Auth.AdminRequiresSSO)}, nil
}

// --- validation helpers ---

var usernameRE = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{1,31}$`)

func normalizeUsername(u string) (string, error) {
	u = strings.ToLower(strings.TrimSpace(u))
	if !usernameRE.MatchString(u) {
		return "", apperr.Invalid("username must be 2-32 characters: lowercase letters, digits, dot, dash, underscore")
	}
	return u, nil
}

func validatePassword(pw string) error {
	if err := security.ValidatePassword(pw); err != nil {
		return apperr.Invalid("%s", err.Error())
	}
	return nil
}

func mapStore(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, store.ErrNotFound):
		return apperr.NotFound("not found")
	case errors.Is(err, store.ErrLinkUsed):
		return apperr.Gone("this link was already used or has expired")
	}
	return apperr.Internal(err)
}
