package domain

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

func privateDir(path string) error {
	if err := os.Mkdir(path, 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return err
	}
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return fmt.Errorf("expected directory, found a different file type: %s", path)
	}
	return nil
}

func materialRoot(project string) string { return filepath.Join(project, ".crew") }

func (s *Store) projectRoots(ctx context.Context, a projectArgs) ([]string, error) {
	if a.Kind != "project" {
		// Wire IDs are opaque strings and may contain filesystem metacharacters.
		hash := sha256.Sum256([]byte(a.ID))
		return []string{filepath.Join(s.dir, "projects", hex.EncodeToString(hash[:]))}, nil
	}
	roots := []string{}
	seen := map[string]bool{}
	requested := map[string]bool{}
	for _, p := range a.Roots {
		if !filepath.IsAbs(p) || requested[p] {
			return nil, invalid("Project roots must be distinct existing absolute directories.")
		}
		requested[p] = true
		root, err := primaryRoot(ctx, p)
		if err != nil {
			return nil, err
		}
		if !seen[root] {
			roots = append(roots, root)
			seen[root] = true
		}
	}
	return roots, nil
}

// primaryRoot uses Git's worktree registry. The first record is the main worktree,
// including when called below a secondary worktree or with a separate Git directory.
func primaryRoot(ctx context.Context, path string) (string, error) {
	root, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", invalid("Project directory is unavailable.")
	}
	info, err := os.Stat(root)
	if err != nil || !info.IsDir() {
		return "", invalid("Project root must be a directory.")
	}
	for dir := root; ; dir = filepath.Dir(dir) {
		_, err := os.Lstat(filepath.Join(dir, ".git"))
		if err == nil {
			break
		}
		if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
		if dir == filepath.Dir(dir) {
			return root, nil
		}
	}
	cmd := exec.CommandContext(ctx, "git", "-C", root, "worktree", "list", "--porcelain", "-z")
	// A parent application may itself have been launched by a Git hook.
	for _, v := range os.Environ() {
		if !strings.HasPrefix(strings.ToUpper(v), "GIT_") {
			cmd.Env = append(cmd.Env, v)
		}
	}
	out, err := cmd.Output()
	if err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		return "", reject("unavailable", "Could not resolve the project's Git worktrees.")
	}
	first, _, _ := bytes.Cut(out, []byte{0, 0})
	fields := bytes.Split(first, []byte{0})
	if len(fields) < 2 || !bytes.HasPrefix(fields[0], []byte("worktree ")) || bytes.Equal(fields[1], []byte("bare")) {
		return "", invalid("Git repository has no primary working directory.")
	}
	main := string(bytes.TrimPrefix(fields[0], []byte("worktree ")))
	if !filepath.IsAbs(main) {
		return "", invalid("Git returned a relative worktree path.")
	}
	return filepath.EvalSymlinks(main)
}

type materialMarker struct {
	Format    string `json:"format"`
	ProjectID string `json:"project_id"`
}

func (s *Store) prepareMaterials(root, id, kind string) error {
	if kind != "project" {
		if err := privateDir(filepath.Dir(root)); err != nil {
			return err
		}
		if err := privateDir(root); err != nil {
			return err
		}
	}
	material := materialRoot(root)
	if err := privateDir(material); err != nil {
		return err
	}
	namespace := filepath.Join(material, "crew-v1")
	want := materialMarker{contractVersion, id}
	if info, err := os.Lstat(namespace); err == nil {
		if !info.IsDir() {
			return reject("revision_conflict", "Material namespace is already occupied.")
		}
		marker := filepath.Join(namespace, "identity.json")
		fi, err := os.Lstat(marker)
		if err != nil || !fi.Mode().IsRegular() {
			return reject("revision_conflict", "Existing material namespace has no recognized identity.")
		}
		b, err := os.ReadFile(marker)
		if err != nil {
			return err
		}
		var got materialMarker
		if json.Unmarshal(b, &got) != nil || got != want {
			return reject("revision_conflict", "Existing material namespace has another identity.")
		}
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	temp, err := os.MkdirTemp(material, ".crew-v1-prepare-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(temp)
	marker, err := json.Marshal(want)
	if err != nil {
		return err
	}
	for _, file := range []struct {
		name    string
		content []byte
	}{{".gitignore", []byte(closedMaterialRules)}, {"identity.json", marker}} {
		if err := writeDurable(filepath.Join(temp, file.name), file.content); err != nil {
			return err
		}
	}
	for _, dir := range []string{"shared", "local"} {
		if err := privateDir(filepath.Join(temp, dir)); err != nil {
			return err
		}
	}
	// A fully prepared namespace becomes visible in one rename. Never rename over
	// a pre-existing directory: a foreign empty namespace also belongs to its owner.
	if _, err := os.Lstat(namespace); err == nil {
		return reject("revision_conflict", "Material namespace appeared concurrently.")
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err := syncDirectory(temp); err != nil {
		return err
	}
	if err := os.Rename(temp, namespace); err != nil {
		return err
	}
	if err := syncDirectory(material); err != nil {
		return err
	}
	return syncDirectory(root)
}

func writeDurable(path string, content []byte) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	if _, err = f.Write(content); err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	return closeErr
}

// Windows does not expose portable directory fsync through os.File.
func syncDirectory(path string) error {
	if runtime.GOOS == "windows" {
		return nil
	}
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	return f.Sync()
}
