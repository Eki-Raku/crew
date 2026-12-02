//go:build darwin || linux

package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestLinuxTerminalPassesHelperArgvLiterally(t *testing.T) {
	dir := t.TempDir()
	terminal := filepath.Join(dir, "fake terminal")
	record := filepath.Join(dir, "argv")
	t.Setenv("CREW_LINUX_ARGV_RECORD", record)
	if err := os.WriteFile(terminal, []byte("#!/bin/sh\nprintf '%s\\0' \"$@\" > \"$CREW_LINUX_ARGV_RECORD\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	helper := []string{"/program with spaces/Crew", claudeWindowCommand, "/workspace ' ; $(echo ignored)", testClaudeNative, "single-ticket"}
	if err := startLinuxTerminal(context.Background(), terminal, helper); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(record)
	got := strings.Split(strings.TrimSuffix(string(raw), "\x00"), "\x00")
	if err != nil || !slices.Equal(got, append([]string{"-e"}, helper...)) {
		t.Fatalf("argv=%q err=%v", got, err)
	}
	if err := startLinuxTerminal(context.Background(), filepath.Join(dir, "missing"), helper); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("spawn error was lost", err)
	}
}
