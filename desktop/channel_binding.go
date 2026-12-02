package main

import (
	"crew.local/runtime/domain"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"

	"crew.local/runtime/execution"
)

var verifyAgain = errors.New("渠道的程序、配置或模型缺少匹配的核验记录，请在「接入渠道」重新验证")

type nativeIdentity struct{ Path, Resolved, Digest, Profile string }

func (identity nativeIdentity) route(version string) *domain.VerifiedRoute {
	return &domain.VerifiedRoute{ProviderScope: fmt.Sprintf("native:%x", sha256.Sum256([]byte(fmt.Sprintf("%q", identity)))), ExecutablePath: identity.Path, ExecutableVersion: version, Fingerprint: identity.Digest}
}

type managementRoute struct {
	execution.Channel
	Revision int
}

func identifyNative(app, path string) (nativeIdentity, error) {
	var result nativeIdentity
	if !filepath.IsAbs(path) {
		return result, verifyAgain
	}
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return result, err
	}
	file, err := os.Open(resolved)
	if err != nil {
		return result, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return result, verifyAgain
	}
	h := sha256.New()
	if _, err = io.Copy(h, file); err != nil {
		return result, err
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return result, err
	}
	// Persist only a digest of profile locations. Never read account credentials.
	profile := fmt.Sprintf("%q", []string{app, home, os.Getenv("XDG_CONFIG_HOME"), os.Getenv("XDG_DATA_HOME"), os.Getenv("CODEX_HOME"), os.Getenv("ANTIGRAVITY_HOME"), os.Getenv("USERPROFILE"), os.Getenv("APPDATA"), os.Getenv("LOCALAPPDATA")})
	return nativeIdentity{filepath.Clean(path), resolved, hex.EncodeToString(h.Sum(nil)), fmt.Sprintf("%x", sha256.Sum256([]byte(profile)))}, nil
}

func (d *Desktop) boundRoute(id, app, model string) (managementRoute, error) {
	var ch managementRoute
	d.org.mu.Lock()
	defer d.org.mu.Unlock()
	store, err := d.domainStore()
	if err != nil {
		return ch, err
	}
	b, err := store.ChannelBinding(d.ctx, id)
	if err != nil || b.AppID != app || !slices.Contains(b.Models, model) {
		return ch, verifyAgain
	}
	d.pathsMu.Lock()
	selected := d.paths[app]
	d.pathsMu.Unlock()
	candidate := b.ExecutablePath
	if selected != "" {
		candidate = selected
	} else {
		name := map[string]string{"codex": "codex", "antigravity": "agy", "claude": "claude"}[app]
		if found, err := exec.LookPath(name); err == nil {
			candidate = found
		}
	}
	identity, err := identifyNative(app, candidate)
	if err != nil || identity.Path != b.ExecutablePath || identity.Resolved != b.ResolvedPath || identity.route(b.ExecutableVersion).ProviderScope != b.ProviderScope {
		return ch, verifyAgain
	}
	return managementRoute{Channel: execution.Channel{ID: id, AppID: app, Enabled: true, ProviderScope: b.ProviderScope, Kind: b.Kind, CredentialRef: b.CredentialRef, Executable: b.ResolvedPath}, Revision: b.Revision}, nil
}
