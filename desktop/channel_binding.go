package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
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
type verifiedBinding struct {
	App, Channel string
	Identity     nativeIdentity
	Models       []string
	Selected     bool
}

func bindingFile(root, id string) string {
	return filepath.Join(root, "verified-channels", fmt.Sprintf("%x.json", sha256.Sum256([]byte(id))))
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

func (d *Desktop) boundRoute(id, app, model string) (execution.Channel, error) {
	var ch execution.Channel
	root, err := machineRoot()
	if err != nil {
		return ch, err
	}
	raw, err := os.ReadFile(bindingFile(root, id))
	if err != nil {
		return ch, verifyAgain
	}
	var b verifiedBinding
	if json.Unmarshal(raw, &b) != nil || b.App != app || b.Channel != id || !slices.Contains(b.Models, model) {
		return ch, verifyAgain
	}
	d.pathsMu.Lock()
	selected := d.paths[app]
	d.pathsMu.Unlock()
	candidate := b.Identity.Path
	if selected != "" {
		candidate = selected
	} else if !b.Selected {
		name := map[string]string{"codex": "codex", "antigravity": "agy", "claude": "claude"}[app]
		if found, err := exec.LookPath(name); err == nil {
			candidate = found
		}
	}
	identity, err := identifyNative(app, candidate)
	if err != nil || identity != b.Identity {
		return ch, verifyAgain
	}
	return execution.Channel{ID: id, AppID: app, Enabled: true, ProviderScope: fmt.Sprintf("native:%x", sha256.Sum256([]byte(fmt.Sprintf("%q", identity)))), Kind: "subscription", CredentialRef: "os-profile:" + app + "-default", Executable: identity.Resolved}, nil
}
