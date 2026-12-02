package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLinuxTerminalSelection(t *testing.T) {
	look := func(paths map[string]string) func(string) (string, error) {
		return func(name string) (string, error) {
			if path, ok := paths[name]; ok {
				return path, nil
			}
			return "", os.ErrNotExist
		}
	}
	dir := t.TempDir()
	both := map[string]string{"x-terminal-emulator": filepath.Join(dir, "x-terminal-emulator"), "xterm": filepath.Join(dir, "xterm")}
	if _, err := linuxTerminal("", func(string) (string, error) {
		t.Fatal("headless launch looked for a terminal")
		return "", nil
	}); err == nil || !strings.Contains(err.Error(), "图形显示") {
		t.Fatal("headless error:", err)
	}
	if _, err := linuxTerminal(":1", look(nil)); err == nil || !strings.Contains(err.Error(), "找不到") {
		t.Fatal("missing terminal error:", err)
	}
	if got, err := linuxTerminal(":1", look(both)); err != nil || got != both["x-terminal-emulator"] {
		t.Fatal(got, err)
	}
	both["x-terminal-emulator"] = "relative-or-untrusted"
	if got, err := linuxTerminal(":1", look(both)); err != nil || got != both["xterm"] {
		t.Fatal(got, err)
	}
}
