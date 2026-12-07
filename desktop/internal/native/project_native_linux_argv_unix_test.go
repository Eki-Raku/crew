//go:build darwin || linux

package native

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestLinuxTerminalPassesHelperArgvLiterally(t *testing.T) {
	dir := t.TempDir()
	terminal := filepath.Join(dir, "fake terminal")
	record := filepath.Join(dir, "argv")
	t.Setenv("CREW_LINUX_ARGV_RECORD", record)
	t.Setenv("PATH", dir)
	const recorder = "#!/bin/sh\nprintf '%s\\0' \"$PATH\" \"$@\" > \"$CREW_LINUX_ARGV_RECORD.tmp\"\n/bin/mv \"$CREW_LINUX_ARGV_RECORD.tmp\" \"$CREW_LINUX_ARGV_RECORD\"\n"
	if err := os.WriteFile(terminal, []byte(recorder), 0700); err != nil {
		t.Fatal(err)
	}
	helper := []string{"/program with spaces/Crew", claudeWindowCommand, "/workspace ' ; $(echo ignored)", testClaudeNative, "single-ticket"}
	if err := startLinuxTerminal(context.Background(), terminal, helper); err != nil {
		t.Fatal(err)
	}
	raw, err := waitTerminalArgv(t, record)
	got := strings.Split(strings.TrimSuffix(string(raw), "\x00"), "\x00")
	if err != nil || !slices.Equal(got, append([]string{"/usr/bin:/bin", "-e", "/usr/bin/env", "PATH=" + dir}, helper...)) {
		t.Fatalf("argv=%q err=%v", got, err)
	}
	if err := startLinuxTerminal(context.Background(), filepath.Join(dir, "missing"), helper); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("spawn error was lost", err)
	}
	if err := os.WriteFile(terminal, []byte("#!/bin/sh\n[ \"$1\" = -e ] || exit 99\nshift\nexec \"$@\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	helper[0] = filepath.Join(dir, "Crew fixture")
	if err := os.WriteFile(helper[0], []byte(recorder), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(record); err != nil {
		t.Fatal(err)
	}
	if err := startLinuxTerminal(context.Background(), terminal, helper); err != nil {
		t.Fatal(err)
	}
	raw, err = waitTerminalArgv(t, record)
	got = strings.Split(strings.TrimSuffix(string(raw), "\x00"), "\x00")
	if err != nil || !slices.Equal(got, append([]string{dir}, helper[1:]...)) {
		t.Fatalf("helper argv and original PATH=%q err=%v", got, err)
	}
}

func waitTerminalArgv(t *testing.T, path string) ([]byte, error) {
	t.Helper()
	deadline := time.Now().Add(4 * time.Second)
	for {
		raw, err := os.ReadFile(path)
		if !errors.Is(err, os.ErrNotExist) || time.Now().After(deadline) {
			return raw, err
		}
		time.Sleep(15 * time.Millisecond)
	}
}
