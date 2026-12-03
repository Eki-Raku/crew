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

// NativeProfileScope identifies an installed route and the native configuration
// directories inherited by it, without opening any credential files.
func NativeProfileScope(app, path, digest string) (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return NativeProfileScopeInHome(app, path, digest, home)
}

// NativeProfileScopeInHome substitutes only the home used by the child CLI.
// The rest of the profile identity is still inherited from this process.
func NativeProfileScopeInHome(app, path, digest, home string) (string, error) {
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", err
	}
	dirs := []string{app, home, os.Getenv("XDG_CONFIG_HOME"), os.Getenv("XDG_DATA_HOME"), os.Getenv("CODEX_HOME"), os.Getenv("ANTIGRAVITY_HOME"), os.Getenv("USERPROFILE"), os.Getenv("APPDATA"), os.Getenv("LOCALAPPDATA")}
	if app == "claude" {
		dirs = append(dirs, os.Getenv("CLAUDE_CONFIG_DIR"), os.Getenv("ANTHROPIC_BASE_URL"), os.Getenv("CLAUDE_CODE_USE_BEDROCK"), os.Getenv("CLAUDE_CODE_USE_VERTEX"), os.Getenv("CLAUDE_CODE_USE_FOUNDRY"))
	}
	profile := fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%q", dirs))))
	identity := struct{ Path, Resolved, Digest, Profile string }{filepath.Clean(path), resolved, digest, profile}
	return fmt.Sprintf("native:%x", sha256.Sum256([]byte(fmt.Sprintf("%q", identity)))), nil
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
	digest := fmt.Sprintf("%x", h.Sum(nil))
	scope, err := NativeProfileScope(app, path, digest)
	if err != nil {
		return i, err
	}
	return Installation{ProviderScope: scope, Path: path, Version: version, Fingerprint: digest, ProfileRef: profile}, nil
}
