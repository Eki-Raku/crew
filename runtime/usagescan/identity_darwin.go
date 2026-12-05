package usagescan

import (
	"fmt"
	"os"
	"syscall"

	"golang.org/x/sys/unix"
)

func fileIdentity(_ *os.File, info os.FileInfo) (string, error) {
	s := info.Sys().(*syscall.Stat_t)
	return fmt.Sprintf("%d:%d:%d:%d", s.Dev, s.Ino, s.Birthtimespec.Sec, s.Birthtimespec.Nsec), nil
}

func openLog(path string) (*os.File, error) {
	fd, err := unix.Open(path, unix.O_RDONLY|unix.O_CLOEXEC|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(fd), path), nil
}
