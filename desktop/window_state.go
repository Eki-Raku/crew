package main

import (
	"context"
	"encoding/json"
	"log"
	"os"
	"path/filepath"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// Window geometry defaults and bounds. The window is user-resizable; the minimum keeps the three-column shell usable.
const (
	defaultWindowWidth  = 1240
	defaultWindowHeight = 810
	minWindowWidth      = 820
	minWindowHeight     = 540
	maxWindowSide       = 8000
)

type windowSize struct {
	Width  int `json:"width"`
	Height int `json:"height"`
}

func windowStatePath(root string) string { return filepath.Join(root, "window-state.json") }

// clampWindowSize applies the minimum and a sanity maximum; an unusable size falls back to the default.
func clampWindowSize(s windowSize) windowSize {
	if s.Width <= 0 || s.Height <= 0 || s.Width > maxWindowSide || s.Height > maxWindowSide {
		return windowSize{defaultWindowWidth, defaultWindowHeight}
	}
	if s.Width < minWindowWidth {
		s.Width = minWindowWidth
	}
	if s.Height < minWindowHeight {
		s.Height = minWindowHeight
	}
	return s
}

// loadWindowSize returns the remembered size, or the default when none is stored or it cannot be read.
func loadWindowSize(root string) windowSize {
	def := windowSize{defaultWindowWidth, defaultWindowHeight}
	raw, err := os.ReadFile(windowStatePath(root))
	if err != nil || len(raw) > 4096 {
		return def
	}
	var s windowSize
	if json.Unmarshal(raw, &s) != nil {
		return def
	}
	return clampWindowSize(s)
}

func saveWindowSize(root string, s windowSize) error {
	s = clampWindowSize(s)
	raw, err := json.Marshal(s)
	if err != nil {
		return err
	}
	tmp := windowStatePath(root) + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, windowStatePath(root))
}

// rememberWindowSize stores the current size so the next launch reopens at it. Called before the window closes.
func (d *Desktop) rememberWindowSize(ctx context.Context, root string) {
	if ctx == nil {
		return
	}
	w, h := runtime.WindowGetSize(ctx)
	if w <= 0 || h <= 0 {
		return
	}
	if err := saveWindowSize(root, windowSize{w, h}); err != nil {
		log.Printf("窗口尺寸保存失败：%v", err)
	}
}
