// Package discovery inspects installed applications without connecting accounts.
package discovery

import (
	"context"
	"crew.local/runtime/internal/nativeenv"
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

type Application struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Kind    string `json:"kind"`
	Path    string `json:"path"`
	Version string `json:"version"`
	Status  string `json:"status"`
	Detail  string `json:"detail"`
}

func Scan(ctx context.Context) []Application { return ScanWithPaths(ctx, nil) }

// LocalExecutable locates one executable without probing an account or model.
func LocalExecutable(app, selected string) (string, error) {
	home, _ := os.UserHomeDir()
	return localExecutable(app, selected, home)
}

// LocalExecutableInHome uses the same search with an explicit home directory.
func LocalExecutableInHome(app, home string) (string, error) {
	return localExecutable(app, "", home)
}

func localExecutable(app, selected, home string) (string, error) {
	name := "codex"
	switch app {
	case "codex":
	case "claude":
		name = "claude"
	case "antigravity":
		name = "agy"
	default:
		return "", errors.New("unsupported local CLI")
	}
	if selected != "" {
		if !filepath.IsAbs(selected) {
			return "", errors.New("selected CLI path is not absolute")
		}
		return exec.LookPath(selected)
	}
	if path, err := exec.LookPath(name); err == nil && filepath.IsAbs(path) {
		return path, nil
	}
	for _, dir := range knownDirs(home) {
		if path, err := exec.LookPath(filepath.Join(dir, name)); err == nil {
			return path, nil
		}
	}
	return "", exec.ErrNotFound
}

// ScanWithPaths gives an explicitly selected executable precedence over discovery.
// An invalid selection stays visible so the user can repair it.
func ScanWithPaths(ctx context.Context, selected map[string]string) []Application {
	home, _ := os.UserHomeDir()
	return scan(ctx, selected, knownDirs(home))
}

func knownDirs(home string) []string {
	var dirs []string
	if runtime.GOOS != "windows" {
		dirs = []string{"/opt/homebrew/bin", "/usr/local/bin"}
	}
	if home != "" {
		dirs = append(dirs, filepath.Join(home, ".local", "bin"), filepath.Join(home, ".npm-global", "bin"))
	}
	return dirs
}

func scan(ctx context.Context, selected map[string]string, dirs []string) []Application {
	var apps []Application
	for _, spec := range [][3]string{{"codex", "Codex CLI", "codex"}, {"antigravity", "Antigravity CLI", "agy"}, {"claude", "Claude Code", "claude"}} {
		id, name, bin := spec[0], spec[1], spec[2]
		app := Application{ID: id, Name: name, Kind: "local_cli", Status: "not_found", Detail: "Searched PATH and known installation directories"}
		path, source := selected[id], "selected"
		if path == "" {
			path, _ = exec.LookPath(bin)
			source = "PATH"
			if !filepath.IsAbs(path) {
				path = ""
			}
			if path == "" {
				if runtime.GOOS == "windows" {
					bin = strings.TrimSuffix(bin, ".exe") + ".exe"
				}
				for _, dir := range dirs {
					p := filepath.Join(dir, bin)
					if _, err := os.Lstat(p); err == nil {
						path = p
						source = "known location"
						break
					}
				}
			}
		}
		if path != "" {
			app.Path = path
			app.Status = "unavailable"
			app.Detail = source + ": executable unavailable"
			if filepath.IsAbs(path) {
				ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
				cmd := exec.CommandContext(ctx, path, "--version")
				cmd.Env = nativeenv.ForCLI()
				cmd.WaitDelay = 250 * time.Millisecond
				out, err := cmd.Output()
				cancel()
				if err == nil && strings.TrimSpace(string(out)) != "" {
					app.Status = "detected"
					app.Version = strings.Split(strings.TrimSpace(string(out)), "\n")[0]
					app.Detail = source + ": --version"
				} else if err == nil || !errors.Is(err, fs.ErrNotExist) {
					app.Detail = source + ": version probe failed"
				}
			}
		}
		for _, alt := range otherPaths(bin, path, dirs) {
			app.Detail += "; " + alt
		}
		apps = append(apps, app)
	}
	detail := "Cloud execution; routine configuration and execution unverified"
	if runtime.GOOS == "darwin" {
		const plist = "/Applications/Grok Bot.app/Contents/Info.plist"
		if _, err := os.Stat(plist); err == nil {
			probe, cancel := context.WithTimeout(ctx, time.Second)
			out, err := exec.CommandContext(probe, "/usr/libexec/PlistBuddy", "-c", "Print :CFBundleShortVersionString", plist).Output()
			cancel()
			if err == nil {
				detail += "; desktop client " + strings.TrimSpace(string(out)) + " at /Applications/Grok Bot.app"
			}
		}
	}
	return append(apps, Application{ID: "grokbot", Name: "Grok Bot", Kind: "hosted", Status: "not_applicable", Detail: detail})
}

func otherPaths(bin, selected string, known []string) []string {
	// LookPath on an absolute basename respects execute permission and PATHEXT.
	if runtime.GOOS == "windows" {
		bin = strings.TrimSuffix(bin, ".exe")
	}
	seen := map[string]bool{filepath.Clean(selected): true}
	selectedInfo, _ := os.Stat(selected)
	var found []string
	search := func(dirs []string, source string) {
		for _, dir := range dirs {
			if !filepath.IsAbs(dir) {
				continue
			}
			path, err := exec.LookPath(filepath.Join(dir, bin))
			if err != nil || seen[path] {
				continue
			}
			seen[path] = true
			label := "also found"
			if st, err := os.Stat(path); err == nil && selectedInfo != nil && os.SameFile(st, selectedInfo) {
				label = "same installation alias"
			}
			found = append(found, label+" ("+source+"): "+path)
		}
	}
	search(filepath.SplitList(os.Getenv("PATH")), "PATH")
	search(known, "known location")
	return found
}
