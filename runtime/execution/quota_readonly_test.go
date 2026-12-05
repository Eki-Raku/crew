package execution

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestReadOnlyQuotaCLIBlocksVendorWrites(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("macOS quota process isolation")
	}
	home := t.TempDir()
	program := filepath.Join(home, "agy")
	const script = `#!/bin/sh
if [ "$1" != usage ] || [ "$2" != --json ]; then exit 1; fi
if (printf changed > "$HOME/write-attempt") 2>/dev/null; then exit 2; fi
printf fixture
`
	if err := os.WriteFile(program, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	cli := ReadOnlyQuotaCLI{Home: home}
	out, err := cli.Run(t.Context(), program, "usage", "--json")
	var exit *exec.ExitError
	if errors.As(err, &exit) && strings.Contains(string(exit.Stderr), "sandbox_apply: Operation not permitted") {
		t.Skip("host sandbox forbids nested sandbox-exec")
	}
	if err != nil || string(out) != "fixture" {
		t.Fatalf("isolated fixture: %q (%v)", out, err)
	}
	if _, err := os.Stat(filepath.Join(home, "write-attempt")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("isolated command changed home: %v", err)
	}
}
