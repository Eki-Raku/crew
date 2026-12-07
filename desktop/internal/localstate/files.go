package localstate

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
)

// Root returns the desktop data directory for this machine.
func Root() (string, error) {
	if path := os.Getenv("CREW_DESKTOP_DATA_DIR"); path != "" {
		if !filepath.IsAbs(path) {
			return "", errors.New("CREW_DESKTOP_DATA_DIR 必须为绝对路径")
		}
		return path, nil
	}
	base, err := os.UserConfigDir()
	return filepath.Join(base, "Crew", "workbench"), err
}

// WriteJSON replaces a local state file after the complete JSON value is written.
func WriteJSON(path string, value any) error {
	b, err := json.Marshal(value)
	if err != nil {
		return err
	}
	if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".draft-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(b)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}
