package main

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	wruntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

// A native picker keeps executable selection an explicit user action.
func (d *Desktop) SelectApplication(id string) (bool, error) {
	names := map[string]string{"codex": "Codex CLI", "antigravity": "Antigravity CLI", "claude": "Claude Code"}
	name, ok := names[id]
	if !ok {
		return false, errors.New("该应用不使用本机 CLI")
	}
	path, err := wruntime.OpenFileDialog(d.ctx, wruntime.OpenDialogOptions{Title: "选择 " + name + " 的可执行文件"})
	if err != nil || path == "" {
		return false, err
	}
	d.pathsMu.Lock()
	defer d.pathsMu.Unlock()
	if d.paths == nil {
		d.paths = map[string]string{}
	}
	d.paths[id] = path
	return true, nil
}

func supportsTerminal(s *taskStore, snap *TaskView) bool {
	if runtime.GOOS != "darwin" || snap.Snapshot.Session == "" || snap.Snapshot.State != "delivered" {
		return false
	}
	bin := snap.Snapshot.Request.Executable
	if bin == "" {
		return false
	}
	if bin == s.checkedPath {
		return s.canResume
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	help, err := exec.CommandContext(ctx, bin, "resume", "--help").Output()
	s.checkedPath = bin
	s.canResume = err == nil && strings.Contains(string(help), "SESSION_ID")
	return s.canResume
}

func shellArg(s string) string { return "'" + strings.ReplaceAll(s, "'", "'\"'\"'") + "'" }

func (d *Desktop) OpenTerminal() error {
	s := &d.tasks
	s.mu.Lock()
	defer s.mu.Unlock()
	snap, err := s.currentSnapshot()
	if err != nil {
		return err
	}
	if snap == nil || !supportsTerminal(s, &TaskView{Snapshot: *snap}) {
		return errors.New("当前执行尚无可用的原生入口")
	}
	script, err := os.CreateTemp(s.root, "resume-*.command")
	if err != nil {
		return err
	}
	// Terminal opens the file asynchronously. The script removes itself on launch.
	body := "#!/bin/sh\nrm -f -- \"$0\"\ncd " + shellArg(snap.Request.Workspace) + " || exit 1\nexec " + shellArg(snap.Request.Executable) + " resume " + shellArg(snap.Session) + "\n"
	_, err = script.WriteString(body)
	if err == nil {
		err = script.Chmod(0700)
	}
	if closeErr := script.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = exec.Command("/usr/bin/open", "-a", "Terminal", filepath.Clean(script.Name())).Run()
	}
	if err != nil {
		os.Remove(script.Name())
	}
	return err
}
