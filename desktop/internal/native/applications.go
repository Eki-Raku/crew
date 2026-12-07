package native

import (
	"context"
	"errors"
	"sync"

	"crew.local/runtime/discovery"
	wruntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

// Applications tracks executable paths explicitly selected for this desktop.
type Applications struct {
	mu    sync.Mutex
	paths map[string]string
}

func (a *Applications) Scan(ctx context.Context) []discovery.Application {
	a.mu.Lock()
	defer a.mu.Unlock()
	if len(a.paths) == 0 {
		return discovery.Scan(ctx)
	}
	return discovery.ScanWithPaths(ctx, a.paths)
}

// A native picker keeps executable selection an explicit user action.
func (a *Applications) Select(ctx context.Context, id string) (bool, error) {
	names := map[string]string{"codex": "Codex CLI", "antigravity": "Antigravity CLI", "claude": "Claude Code"}
	name, ok := names[id]
	if !ok {
		return false, errors.New("该应用不使用本机 CLI")
	}
	path, err := wruntime.OpenFileDialog(ctx, wruntime.OpenDialogOptions{Title: "选择 " + name + " 的可执行文件"})
	if err != nil || path == "" {
		return false, err
	}
	a.SetPath(id, path)
	return true, nil
}

func (a *Applications) SelectedPath(id string) string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.paths[id]
}

func (a *Applications) SetPath(id, path string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.paths == nil {
		a.paths = make(map[string]string)
	}
	a.paths[id] = path
}
