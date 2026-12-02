package delivery

import (
	"errors"
	"os"
)

func directoryKey(f *os.File) (string, error) {
	return "", errors.New("Windows Git repository identity guard unavailable")
}
func pinnedGit(*os.File, string, ...string) (string, error) {
	return "", errors.New("Windows Git repository pin unavailable")
}

func PinnedGit([]string) error { return errors.New("Windows Git repository pin unavailable") }
