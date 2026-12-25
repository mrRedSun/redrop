package review

// The content host's two endpoints take one small JSON object each
// (DESIGN.md "Review guides", "Endpoints"). Both are read with the strict
// reader: no unknown or duplicate members, no trailing data.

// StateRequest asks for a round's current state.
type StateRequest struct {
	Version int
}

// AppendRequest appends one event to a round, if the round's last sequence
// number is still ExpectedSeq.
type AppendRequest struct {
	Version     int
	ExpectedSeq int
	Event       Event
}

// DecodeStateRequest reads {"version": N}.
func DecodeStateRequest(data []byte) (StateRequest, error) {
	v, err := parseJSON(data, 2)
	if err != nil {
		return StateRequest{}, invalid("the request could not be read")
	}
	ps := &Problems{}
	rd := &reader{problems: ps}
	m := rd.fields(v, "", []string{"version"}, nil)
	n, _ := rd.integer(m["version"], "version", 1, 1<<31-1)
	if m == nil || ps.Len() > 0 {
		return StateRequest{}, invalid("send {\"version\": N}")
	}
	return StateRequest{Version: n}, nil
}

// DecodeAppendRequest reads {"version": N, "expectedSeq": S, "event": {...}}.
func DecodeAppendRequest(data []byte) (AppendRequest, error) {
	v, err := parseJSON(data, JSONDepth)
	if err != nil {
		return AppendRequest{}, invalid("the request could not be read")
	}
	ps := &Problems{}
	rd := &reader{problems: ps}
	m := rd.fields(v, "", []string{"version", "expectedSeq", "event"}, nil)
	if m == nil || ps.Len() > 0 {
		return AppendRequest{}, invalid("send {\"version\", \"expectedSeq\", \"event\"}")
	}
	version, _ := rd.integer(m["version"], "version", 1, 1<<31-1)
	seq, _ := rd.integer(m["expectedSeq"], "expectedSeq", 0, RoundEvents)
	if ps.Len() > 0 {
		return AppendRequest{}, invalid("version and expectedSeq are whole numbers")
	}
	e, err := DecodeRequestEvent(m["event"])
	if err != nil {
		return AppendRequest{}, err
	}
	return AppendRequest{Version: version, ExpectedSeq: seq, Event: e}, nil
}
