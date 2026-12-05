//go:build go1.24

package domain

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestMVPAssignmentSourcesFreezeOnlySelectedLocalMarkdown(t *testing.T) {
	root := t.TempDir()
	out := t.TempDir()
	for _, p := range []struct{ dir, name, text string }{
		{root, "甲.md", "作用域甲"},
		{root, "乙.md", "作用域乙"},
		{out, "其他.md", "外部材料"},
	} {
		if err := os.WriteFile(filepath.Join(p.dir, p.name), []byte(p.text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(filepath.Join(out, "其他.md"), filepath.Join(root, "旁路.md")); err != nil {
		t.Fatal(err)
	}
	names, err := mvpDocumentList(root)
	if err != nil || !slices.Equal(names, []string{"乙.md", "甲.md"}) {
		t.Fatalf("source list %v: %v", names, err)
	}
	first, err := mvpAssignmentSources(root, []string{"甲.md", "甲.md"})
	if err != nil || len(first) != 1 || first[0].Text != "作用域甲" || first[0].Version != hash([]byte("作用域甲")) {
		t.Fatalf("source snapshot %v: %v", first, err)
	}
	for _, name := range []string{"旁路.md", "../其他.md", filepath.Join(out, "其他.md")} {
		if got, err := mvpAssignmentSources(root, []string{name}); err == nil {
			t.Fatalf("unexpected source %q: %+v", name, got)
		}
	}
}
