// Package control serializes runner-side decisions in a private machine directory.
// Upstream project sequence numbers are supplied by the trusted domain bridge.
package control

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
)

var id = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)

func ValidID(v string) bool { return id.MatchString(v) }

// WithLock runs a bounded update under an OS lock released on process exit.
func WithLock(dir string, fn func() error) error {
	return withLock(dir, false, fn)
}

// WithTryLock skips work already owned by another process.
func WithTryLock(dir string, fn func() error) error { return withLock(dir, true, fn) }
func withLock(dir string, try bool, fn func() error) error {
	if !filepath.IsAbs(dir) {
		return errors.New("absolute control directory required")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.OpenFile(filepath.Join(dir, ".lock"), os.O_RDWR|os.O_CREATE, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	if err = lockFile(f, try); try && errors.Is(err, errBusy) {
		return nil
	} else if err != nil {
		return err
	}
	return fn()
}
func Read(path string, out any) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, out)
}
func Save(path string, v any) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".pending-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(v)
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), path)
}
