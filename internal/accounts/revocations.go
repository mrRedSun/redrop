package accounts

// Revocations is told when access ends before its time: an account is
// disabled, or an API token deleted. Long-lived connections made with that
// access (tunnels, DESIGN.md "Tunnels") end then; requests are checked on
// their own.
type Revocations interface {
	EndUser(userID string)
	EndToken(tokenID string)
}

// noRevocations is the default when nothing must hear about ended access.
type noRevocations struct{}

func (noRevocations) EndUser(string)  {}
func (noRevocations) EndToken(string) {}

func (s *Service) userDisabled(userID string) { s.revocations.EndUser(userID) }

func (s *Service) tokenDeleted(tokenID string) { s.revocations.EndToken(tokenID) }
