package quota

import (
	"os"
	"path/filepath"

	"crew.local/runtime/domain"
)

var machineTools = [...]string{"codex", "claude", "antigravity"}

const undetected = "none"

// detectTool only resolves an installed executable or stats a local artifact.
// resolve must perform discovery without running a command.
func (f CLICredentials) detectTool(app string, resolve domain.MVPExecutable) (program, detection string) {
	if resolve != nil {
		path, err := resolve(app)
		if err == nil && filepath.IsAbs(path) {
			if canonical, err := filepath.EvalSymlinks(path); err == nil {
				path = canonical
			}
			return path, "cli"
		}
	}
	switch app {
	case "codex":
		dir := f.configDir(f.CodexHome, ".codex")
		if dir != "" {
			if info, err := os.Stat(filepath.Join(dir, "auth.json")); err == nil && info.Mode().IsRegular() {
				return "", "credential_file"
			}
		}
	case "claude":
		if isConfigDir(f.configDir(f.ClaudeHome, ".claude")) {
			return "", "credential_file"
		}
	case "antigravity":
		if f.Home != "" || f.AgyConfigDir != "" {
			root, override := f.agyRoot()
			if override && isConfigDir(root) || isConfigDir(filepath.Join(root, "antigravity-cli")) {
				return "", "credential_file"
			}
		}
	}
	return "", undetected
}

func (f CLICredentials) configDir(override, name string) string {
	if override != "" {
		return override
	}
	if f.Home != "" {
		return filepath.Join(f.Home, name)
	}
	return ""
}

func isConfigDir(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}
