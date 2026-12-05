package usagescan

import (
	"fmt"
	"os"
	"syscall"

	"golang.org/x/sys/unix"
)

func fileIdentity(f *os.File, info os.FileInfo) (string, error) {
	s := info.Sys().(*syscall.Stat_t)
	var x unix.Statx_t
	if unix.Statx(int(f.Fd()), "", unix.AT_EMPTY_PATH, unix.STATX_BTIME, &x) == nil && x.Mask&unix.STATX_BTIME != 0 {
		return fmt.Sprintf("%d:%d:%d:%d", s.Dev, s.Ino, x.Btime.Sec, x.Btime.Nsec), nil
	}
	return fmt.Sprintf("%d:%d", s.Dev, s.Ino), nil
}

func openLog(path string) (*os.File, error) {
	fd, err := unix.Open(path, unix.O_RDONLY|unix.O_CLOEXEC|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(fd), path), nil
}
