//go:build darwin || linux

package native

import (
	"errors"
	"os"
	"path/filepath"
	"syscall"
)

// Keep the lock inode for subsequent requests. Only a process holding its open file
// description owns the window, including a CLI that inherited the descriptor.
func lockNativeWindow(dir string) (*os.File, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	lock, err := os.OpenFile(filepath.Join(dir, ".lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	for {
		err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if !errors.Is(err, syscall.EINTR) {
			break
		}
	}
	if err != nil {
		_ = lock.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) {
			err = nativeWindowBusy
		}
		return nil, err
	}
	return lock, nil
}
