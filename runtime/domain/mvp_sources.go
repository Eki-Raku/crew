//go:build go1.24

package domain

import (
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"unicode/utf8"
)

const mvpMaxSourceBytes = 24 << 10

func mvpDocumentPath(name string) bool {
	if !fs.ValidPath(name) || !strings.EqualFold(path.Ext(name), ".md") {
		return false
	}
	for _, component := range strings.Split(name, "/") {
		if strings.HasPrefix(component, ".") || component == "node_modules" || component == "vendor" {
			return false
		}
	}
	return true
}

func mvpDocumentList(directory string) ([]string, error) {
	tree, err := os.OpenRoot(directory)
	if err != nil {
		return nil, err
	}
	defer tree.Close()
	names := []string{}
	err = fs.WalkDir(tree.FS(), ".", func(name string, ent fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			if name == "." {
				return walkErr
			}
			return nil
		}
		base := ent.Name()
		if ent.IsDir() && name != "." && (strings.HasPrefix(base, ".") || base == "node_modules" || base == "vendor") {
			return fs.SkipDir
		}
		if len(names) >= 120 {
			return fs.SkipAll
		}
		if ent.Type().IsRegular() && mvpDocumentPath(name) {
			names = append(names, name)
		}
		return nil
	})
	return names, err
}

func mvpAssignmentSources(directory string, requested []string) ([]mvpSource, error) {
	out := []mvpSource{}
	if len(requested) == 0 {
		return out, nil
	}
	if len(requested) > 8 {
		return nil, errors.New("too many Markdown files for the assignment")
	}
	tree, err := os.OpenRoot(directory)
	if err != nil {
		return nil, err
	}
	defer tree.Close()
	names := slices.Clone(requested)
	slices.Sort(names)
	names = slices.Compact(names)
	total := 0
	for _, name := range names {
		if !mvpDocumentPath(name) {
			return nil, errors.New("invalid assignment source path")
		}
		local := filepath.FromSlash(name)
		info, err := tree.Lstat(local)
		if err != nil || !info.Mode().IsRegular() || info.Size() > mvpMaxSourceBytes {
			return nil, errors.New("assignment source is unavailable or too large")
		}
		f, err := tree.Open(local)
		if err != nil {
			return nil, err
		}
		opened, err := f.Stat()
		if err != nil || !os.SameFile(info, opened) {
			_ = f.Close()
			return nil, errors.New("assignment source changed while reading")
		}
		b, err := io.ReadAll(io.LimitReader(f, mvpMaxSourceBytes+1))
		_ = f.Close()
		total += len(b)
		if err != nil || !utf8.Valid(b) || strings.TrimSpace(string(b)) == "" || len(b) > mvpMaxSourceBytes || total > 64<<10 {
			return nil, errors.New("assignment sources exceed their valid text bounds")
		}
		out = append(out, mvpSource{Path: name, Version: hash(b), Text: string(b)})
	}
	return out, nil
}
