//go:build !unix

package agentskill

import "os"

// readNoFollowFlags: there is no O_NOFOLLOW here; ReadFileNoFollow's Lstat
// and SameFile checks around the open refuse a link instead.
const readNoFollowFlags = os.O_RDONLY

// writeNewFlags: O_EXCL refuses any existing entry, a link included.
const writeNewFlags = os.O_WRONLY | os.O_CREATE | os.O_EXCL
