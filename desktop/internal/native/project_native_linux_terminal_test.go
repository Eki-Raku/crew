//go:build darwin || linux

package native

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestLinuxTerminalSelection(t *testing.T) {
	systemBin, alternatives, shadow := t.TempDir(), t.TempDir(), t.TempDir()
	t.Setenv("PATH", shadow)
	for _, name := range []string{"x-terminal-emulator", "xterm"} {
		path := filepath.Join(shadow, name)
		if err := os.WriteFile(path, []byte("#!/bin/sh\nexit 99\n"), 0700); err != nil {
			t.Fatal(err)
		}
		if got, err := exec.LookPath(name); got != path || err != nil {
			t.Fatalf("PATH shadow fixture %q: %q %v", name, got, err)
		}
	}
	if _, err := linuxTerminal("", systemBin); err == nil || !strings.Contains(err.Error(), "图形显示") {
		t.Fatal("headless error:", err)
	}
	if _, err := linuxTerminal(":1", systemBin); err == nil || !strings.Contains(err.Error(), "找不到") {
		t.Fatal("PATH shadow accepted without a system terminal:", err)
	}

	xterm := filepath.Join(systemBin, "xterm")
	if err := os.WriteFile(xterm, []byte("#!/bin/sh\n"), 0700); err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(systemBin, "x-terminal-emulator")
	registration := filepath.Join(alternatives, "x-terminal-emulator")
	if err := os.Symlink(registration, alias); err != nil {
		t.Fatal(err)
	}
	if got, err := linuxTerminal(":1", systemBin); err != nil || got != xterm {
		t.Fatal("broken alternatives link did not fall back to system xterm:", got, err)
	}
	if err := os.Symlink(xterm, registration); err != nil {
		t.Fatal(err)
	}
	if got, err := linuxTerminal(":1", systemBin); err != nil || got != alias {
		t.Fatal("system alternatives link was not selected:", got, err)
	}
}
