//go:build !windows

package discovery

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPathPrecedenceAndFailures(t *testing.T) {
	first, second := t.TempDir(), t.TempDir()
	t.Setenv("PATH", first)
	fake := func(dir, name, script string) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte("#!/bin/sh\n"+script), 0700); err != nil {
			t.Fatal(err)
		}
		return p
	}
	installed := fake(first, "codex", "test \"$1\" = --version && echo v1")
	alternate := fake(second, "codex", "echo v2")
	fake(second, "agy", "exit 2")
	ctx := context.Background()
	apps := scan(ctx, nil, []string{second})
	if len(apps) != 4 || apps[0].Path != installed || apps[0].Version != "v1" || !strings.Contains(apps[0].Detail, alternate) || apps[1].Status != "unavailable" || !strings.Contains(apps[1].Detail, "known location") || apps[2].Status != "not_found" || apps[3].Kind != "hosted" {
		t.Fatalf("%+v", apps)
	}
	apps = scan(ctx, map[string]string{"codex": alternate, "claude": filepath.Join(first, "missing")}, nil)
	if apps[0].Version != "v2" || !strings.Contains(apps[0].Detail, installed) || apps[2].Status != "unavailable" {
		t.Fatalf("%+v", apps)
	}
}
