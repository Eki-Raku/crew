package control

import (
	"os"
	"syscall"
	"unsafe"
)

var lock = syscall.NewLazyDLL("kernel32.dll").NewProc("LockFileEx")

var errBusy = syscall.Errno(33)

func lockFile(f *os.File, try bool) error {
	flags := uintptr(2)
	if try {
		flags |= 1
	}
	var over syscall.Overlapped
	r, _, e := lock.Call(f.Fd(), flags, 0, 1, 0, uintptr(unsafe.Pointer(&over)))
	if r == 0 {
		return e
	}
	return nil
}
