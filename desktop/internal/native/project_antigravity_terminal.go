package native

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"time"

	"crew.local/runtime/execution"
)

var antigravityHistoryUnavailable = errors.New("找不到与该执行和工作区匹配的 Antigravity 本机会话")
var antigravitySessionActive = errors.New("此 Antigravity 原会话仍在打开，请关闭原窗口后重试")

var antigravityListRow = regexp.MustCompile(`^(\S+)\s+[\d.]+\s+\S+\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+(idle|active)(?:\s|$)`)

func checkAntigravityResume(ctx context.Context, id string, snap execution.Snapshot, homeOverride string) error {
	r := snap.Request
	if r.ProviderRef != "" {
		return errors.New("Antigravity 终端入口仅支持本机默认渠道")
	}
	exited := slices.ContainsFunc(snap.Events, func(e execution.Event) bool {
		return e.Source == "host" && e.Type == "delivered"
	})
	if snap.State != "delivered" || !exited {
		return errors.New("Crew 尚未确认此 Antigravity 执行已成功退出，暂不能重开")
	}
	home := homeOverride
	if home == "" {
		var err error
		home, err = os.UserHomeDir()
		if err != nil {
			return antigravityHistoryUnavailable
		}
	}
	if !filepath.IsAbs(home) || (runtime.GOOS == "windows" && !windowsDrivePath(home)) || !nativeThreadID.MatchString(id) {
		return antigravityHistoryUnavailable
	}
	scope, err := execution.NativeProfileScopeInHome("antigravity", r.Executable, r.Fingerprint, home)
	if err != nil || scope != r.ProviderScope || !matchesNativeProgram(r) {
		return errors.New("此终端的 Antigravity CLI 安装或配置与原会话不符")
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if !antigravityHistoryMatches(ctx, filepath.Join(home, ".gemini", "antigravity-cli"), id, r.Workspace) {
		return antigravityHistoryUnavailable
	}
	// A missing UUID can open an empty TUI. Require the exact row and check
	// native presence, including windows opened outside Crew.
	cmd := exec.CommandContext(ctx, r.Executable, "conversations", "list", "--limit", "0")
	cmd.Dir = r.Workspace
	// Bound pipe cleanup if a descendant keeps stdout open after agy exits.
	cmd.WaitDelay = 250 * time.Millisecond
	hideNativeProbe(cmd)
	setAntigravityHome(cmd, homeOverride)
	out, err := cmd.Output()
	if err != nil {
		return antigravityHistoryUnavailable
	}
	switch antigravitySessionStatus(string(out), id) {
	case "idle":
		return nil
	case "active":
		return antigravitySessionActive
	default:
		return antigravityHistoryUnavailable
	}
}

func setAntigravityHome(cmd *exec.Cmd, home string) {
	if home != "" {
		cmd.Env = append(cmd.Environ(), "HOME="+home)
	}
}

func antigravitySessionStatus(list, id string) string {
	var status string
	for line := range strings.SplitSeq(list, "\n") {
		field, _, _ := strings.Cut(line, " ")
		if field != id {
			continue
		}
		row := antigravityListRow.FindStringSubmatch(line)
		if row == nil || status != "" {
			return ""
		}
		status = row[2]
	}
	return status
}

// agy stores the workspace in its index and the trajectory in a separate
// database. A stale index or a file alone does not prove a resumable session.
// Query only identity metadata and leave both databases read-only.
func antigravityHistoryMatches(ctx context.Context, dir, id, workspace string) bool {
	var raw string
	err := readAntigravityIdentity(ctx, filepath.Join(dir, "conversation_summaries.db"),
		"SELECT workspace_uris FROM conversation_summaries WHERE conversation_id = ?", id, &raw)
	var uris []string
	if err != nil || json.Unmarshal([]byte(raw), &uris) != nil || len(uris) != 1 {
		return false
	}
	recorded := antigravityWorkspacePath(uris[0], runtime.GOOS)
	if !filepath.IsAbs(recorded) {
		return false
	}
	expected, err := os.Stat(workspace)
	if err != nil || !expected.IsDir() {
		return false
	}
	actual, err := os.Stat(recorded)
	if err != nil || !os.SameFile(actual, expected) {
		return false
	}
	// The CLI still lists a trajectory after its steps have been deleted.
	// Check for missing steps without reading their contents.
	var actualID string
	err = readAntigravityIdentity(ctx, filepath.Join(dir, "conversations", id+".db"),
		"SELECT cascade_id FROM trajectory_meta WHERE cascade_id = ? AND EXISTS (SELECT 1 FROM steps) LIMIT 1", id, &actualID)
	return err == nil && actualID == id
}

func antigravityWorkspacePath(raw, platform string) string {
	uri, err := url.Parse(raw)
	if err != nil || uri.Scheme != "file" || uri.Host != "" || uri.User != nil || uri.Opaque != "" ||
		uri.RawQuery != "" || uri.ForceQuery || uri.Fragment != "" {
		return ""
	}
	if platform == "windows" {
		drive, rooted := strings.CutPrefix(uri.Path, "/")
		if !rooted || !windowsDrivePath(drive) || strings.Contains(drive, `\`) {
			return ""
		}
		return strings.ReplaceAll(drive, "/", `\`)
	}
	return uri.Path
}

func antigravityReadOnlyURI(path, platform string) string {
	if platform == "windows" {
		path = "/" + strings.ReplaceAll(path, `\`, "/")
	}
	uri := url.URL{Scheme: "file", Path: path, RawQuery: "mode=ro"}
	return uri.String()
}

func readAntigravityIdentity(ctx context.Context, path, query, id string, dst *string) error {
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return antigravityHistoryUnavailable
	}
	db, err := sql.Open("sqlite", antigravityReadOnlyURI(path, runtime.GOOS))
	if err != nil {
		return err
	}
	defer db.Close()
	return db.QueryRowContext(ctx, query, id).Scan(dst)
}
