package execution

import (
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Installation is nonsecret machine evidence. The domain assigns a binding revision.
type Installation struct {
	Path          string `json:"path"`
	Version       string `json:"version"`
	Fingerprint   string `json:"fingerprint"`
	ProviderScope string `json:"provider_scope"`
	ProfileRef    string `json:"profile_ref"`
}

func installation(ctx context.Context, app, path, profile string) (Installation, error) {
	var i Installation
	if !filepath.IsAbs(path) {
		return i, failure("channel_reverification_required")
	}
	f, err := os.Open(path)
	if err != nil {
		return i, failure("channel_reverification_required")
	}
	defer f.Close()
	before, err := f.Stat()
	if err != nil || !before.Mode().IsRegular() {
		return i, failure("channel_reverification_required")
	}
	h := sha256.New()
	if _, err = io.Copy(h, f); err != nil {
		return i, err
	}
	probe, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	out, err := probeCommand(probe, path, "--version").Output()
	if err != nil {
		return i, failure("executable_version_unverified")
	}
	after, err := os.Stat(path)
	if err != nil || !os.SameFile(before, after) || before.Size() != after.Size() || !before.ModTime().Equal(after.ModTime()) {
		return i, failure("installation_changed")
	}
	version := strings.TrimSpace(string(out))
	if version == "" || strings.Contains(version, "\n") || len(version) > 256 {
		return i, failure("invalid_version")
	}
	if profile == "" {
		profile = "os-profile:" + app + "-default"
	}
	return Installation{ProviderScope: profile, Path: path, Version: version, Fingerprint: fmt.Sprintf("%x", h.Sum(nil)), ProfileRef: profile}, nil
}
