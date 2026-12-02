//go:build darwin || linux

package delivery

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"time"
)

func directoryKey(f *os.File) (string, error) {
	st, err := f.Stat()
	if err != nil {
		return "", err
	}
	if !st.IsDir() {
		return "", errors.New("expected directory")
	}
	id := st.Sys().(*syscall.Stat_t)
	return fmt.Sprintf("%d:%d", id.Dev, id.Ino), nil
}
func pinnedGit(common *os.File, input string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	self, err := os.Executable()
	if err != nil {
		return "", err
	}
	cmd := exec.CommandContext(ctx, self, append([]string{"pinned-git"}, args...)...)
	cmd.ExtraFiles = []*os.File{common}
	cmd.Stdin = strings.NewReader(input)
	cmd.Env = []string{}
	for _, v := range os.Environ() {
		if !strings.HasPrefix(v, "GIT_") {
			cmd.Env = append(cmd.Env, v)
		}
	}

	out, err := cmd.Output()
	return string(out), err
}

// PinnedGit is the private subprocess entry point. fchdir uses the inherited
// directory object even if the original workspace path was renamed or replaced.
func PinnedGit(args []string) error {
	dir := os.NewFile(3, "git-common")
	if dir == nil {
		return errors.New("missing directory handle")
	}
	if err := dir.Chdir(); err != nil {
		return err
	}
	dir.Close()
	binary, err := exec.LookPath("git")
	if err != nil {
		return err
	}
	return syscall.Exec(binary, append([]string{"git", "--git-dir=."}, args...), os.Environ())
}
