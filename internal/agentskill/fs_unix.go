//go:build unix

package agentskill

import (
	"os"
	"syscall"
)

// readNoFollowFlags never opens a file through a final symlink, and does
// not block on a FIFO swapped in after the Lstat check.
const readNoFollowFlags = os.O_RDONLY | syscall.O_NOFOLLOW | syscall.O_NONBLOCK

const writeNewFlags = os.O_WRONLY | os.O_CREATE | os.O_EXCL | syscall.O_NOFOLLOW
