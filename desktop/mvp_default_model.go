package main

import (
	"bufio"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

var codexTopLevelModel = regexp.MustCompile(`^model\s*=\s*(?:"([^"\\]*)"|'([^']*)')\s*(?:#.*)?$`)

// codexDefaultModel reads the model Codex uses when an employee has none set:
// the top-level `model` key of config.toml in the Codex home. It returns ""
// when the file or key is missing, so callers fall back to a generic label.
func codexDefaultModel(home string) string {
	if home == "" || !filepath.IsAbs(home) {
		return ""
	}
	f, err := os.Open(filepath.Join(home, "config.toml"))
	if err != nil {
		return ""
	}
	defer f.Close()
	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if strings.HasPrefix(line, "[") {
			return ""
		}
		if m := codexTopLevelModel.FindStringSubmatch(line); m != nil {
			return strings.TrimSpace(m[1] + m[2])
		}
	}
	return ""
}

func mvpCodexHome() string {
	if home := os.Getenv("CODEX_HOME"); home != "" {
		return home
	}
	if userHome, err := os.UserHomeDir(); err == nil {
		return filepath.Join(userHome, ".codex")
	}
	return ""
}

// mvpChannelDefaultModels adds `default_model` to each channel whose native
// default model is known (Codex only for now).
func mvpChannelDefaultModels(data any, codexHome string) {
	view, ok := data.(map[string]any)
	if !ok {
		return
	}
	channels, _ := view["channels"].([]map[string]any)
	var codex string
	for _, channel := range channels {
		if channel["provider"] != "codex" {
			continue
		}
		if codex == "" {
			codex = codexDefaultModel(codexHome)
		}
		if codex != "" {
			channel["default_model"] = codex
		}
	}
}
