//go:build darwin || linux

package control

import (
	"os"
	"syscall"
)

var errBusy = syscall.EWOULDBLOCK

func lockFile(f *os.File, try bool) error {
	flags := syscall.LOCK_EX
	if try {
		flags |= syscall.LOCK_NB
	}
	for {
		err := syscall.Flock(int(f.Fd()), flags)
		if err != syscall.EINTR {
			return err
		}
	}
}
