package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

type projectDelivery struct {
	Revision   int      `json:"revision"`
	Target     string   `json:"target_branch"`
	Reviewer   *string  `json:"reviewer_id"`
	Acceptance []string `json:"acceptance"`
}
type taskDelivery struct {
	Revision   int     `json:"project_revision"`
	Reviewer   *string `json:"reviewer_id"`
	Acceptor   string  `json:"acceptor_id"`
	Artifact   string  `json:"artifact_path"`
	Repository string  `json:"repository_root,omitempty"`
}

// The project snapshot and the compare-and-set writer use the same immutable event.
const deliveryProjection = `(SELECT json_extract(v.body,'$.data') FROM events v WHERE v.project_id=projects.id AND json_extract(v.body,'$.event')='project.delivery.configured' ORDER BY v.seq DESC LIMIT 1)`

func deliverySettings(ctx context.Context, tx *sql.Tx, p string) (projectDelivery, []string, error) {
	var raw, dirs []byte
	err := tx.QueryRowContext(ctx, "SELECT "+deliveryProjection+",roots FROM projects WHERE id=?", p).Scan(&raw, &dirs)
	var d projectDelivery
	var roots []string
	if err != nil {
		return d, nil, noRows(err, "project")
	}
	if raw != nil {
		if err = json.Unmarshal(raw, &d); err != nil {
			return d, nil, err
		}
	}
	err = json.Unmarshal(dirs, &roots)
	return d, roots, err
}

func localBranch(name string) bool {
	if name == "" || name == "HEAD" || name == "@" || strings.HasPrefix(name, "-") || strings.HasPrefix(name, "refs/") || strings.HasSuffix(name, ".") || strings.Contains(name, "..") || strings.Contains(name, "@{") || strings.ContainsAny(name, "~^:?*[\\") {
		return false
	}
	for _, r := range name {
		if r <= 32 || r == 127 {
			return false
		}
	}
	for _, part := range strings.Split(name, "/") {
		if part == "" || strings.HasPrefix(part, ".") || strings.HasSuffix(part, ".lock") {
			return false
		}
	}
	return true
}

func configureDelivery(ctx context.Context, tx *sql.Tx, r request) (string, error) {
	var a struct {
		Project  string          `json:"project_id"`
		Expected int             `json:"expected_revision"`
		Delivery projectDelivery `json:"delivery"`
	}
	if err := decode(r.Data, &a); err != nil {
		return "", err
	}
	current, _, err := deliverySettings(ctx, tx, a.Project)
	if err != nil {
		return "", err
	}
	d := a.Delivery
	if err = checkRevision(current.Revision, a.Expected, d.Revision); err != nil {
		return "", err
	}
	if !localBranch(d.Target) {
		return "", invalid("Select a local target branch.")
	}
	if d.Reviewer != nil {
		if err = employeeScope(ctx, tx, *d.Reviewer, a.Project); err != nil {
			return "", err
		}
	}
	if err = saveMaterial(ctx, tx, a.Project, "shared", "git-delivery", a.Project, d.Revision, d); err != nil {
		return "", err
	}
	return a.Project, workEvent(ctx, tx, a.Project, r, "project.delivery.configured", d)
}

// A proposed worktree may not exist yet. Resolve the existing parent so two
// spellings through a symlink cannot allocate the same location.
func worktreePath(path string) (string, error) {
	path = filepath.Clean(path)
	if !filepath.IsAbs(path) {
		return "", invalid("The worktree requires an absolute path.")
	}
	if _, err := os.Lstat(path); errors.Is(err, fs.ErrNotExist) {
		if filepath.Dir(path) == path {
			return "", invalid("The worktree volume is unavailable.")
		}
		parent, err := worktreePath(filepath.Dir(path))
		if err != nil {
			return "", err
		}
		return filepath.Join(parent, filepath.Base(path)), nil
	} else if err != nil {
		return "", err
	}
	info, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", invalid("The worktree path must refer to a directory.")
	}
	return filepath.EvalSymlinks(path)
}

func prepareGitTask(ctx context.Context, tx *sql.Tx, t *task) error {
	w := t.Workspace
	if w.Branch == nil && w.Target == nil && t.GitDelivery == nil {
		if slices.ContainsFunc(t.Steps, func(st step) bool { return st.Kind == "merge" }) {
			defaults, _, err := deliverySettings(ctx, tx, t.Project)
			if err != nil {
				return err
			}
			if defaults.Revision != 0 {
				return conflict("Pin the configured Git delivery before planning a merge.")
			}
		}
		return nil
	}
	if w.Branch == nil || w.Target == nil || !localBranch(*w.Branch) || !localBranch(*w.Target) || *w.Branch == *w.Target {
		return invalid("Git delivery requires distinct local work and target branches.")
	}
	defaults, roots, err := deliverySettings(ctx, tx, t.Project)
	if err != nil {
		return err
	}
	d := t.GitDelivery
	if d == nil && defaults.Revision != 0 {
		return conflict("Pin the configured Git delivery revision and task signers.")
	}
	if d != nil {
		if d.Revision != defaults.Revision || !sameJSON(d.Reviewer, defaults.Reviewer) || defaults.Revision != 0 && *w.Target != defaults.Target {
			return conflict("Project delivery settings changed or do not match this task.")
		}
		if d.Reviewer != nil {
			if err = employeeScope(ctx, tx, *d.Reviewer, t.Project); err != nil {
				return err
			}
		}
		if err = employeeScope(ctx, tx, d.Acceptor, t.Project); err != nil {
			return err
		}
		if !fs.ValidPath(d.Artifact) || d.Artifact == "." || !filepath.IsLocal(d.Artifact) || strings.ContainsAny(d.Artifact, ":\\") || strings.HasPrefix(d.Artifact, "-") {
			return invalid("Expected artifact must be a relative repository path.")
		}
		if d.Repository == "" && len(roots) == 1 {
			d.Repository = roots[0]
		}
		if !slices.Contains(roots, d.Repository) {
			return invalid("Select one of the registered project roots for this change.")
		}
		for _, criterion := range defaults.Acceptance {
			if !slices.Contains(t.Acceptance, criterion) {
				t.Acceptance = append(t.Acceptance, criterion)
			}
		}
	}
	path, err := worktreePath(w.Root)
	if err != nil {
		return err
	}
	if d != nil && slices.Contains(roots, path) {
		return conflict("Assign an independent worktree to this change.")
	}
	// Check existing task bodies as well as new plans. The SQLite writer lock is
	// held through insertion, so independent host connections cannot double-book.
	writes := slices.ContainsFunc(t.Steps, func(st step) bool { return st.Kind == "work" || st.Kind == "merge" })
	rows, err := tx.QueryContext(ctx, `SELECT body FROM tasks WHERE json_extract(body,'$.workspace.branch') IS NOT NULL
        AND EXISTS(SELECT 1 FROM json_each(tasks.body,'$.steps') st WHERE json_extract(st.value,'$.kind') IN ('work','merge'))`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var raw []byte
		if err = rows.Scan(&raw); err != nil {
			return err
		}
		var prior task
		if err = json.Unmarshal(raw, &prior); err != nil {
			return err
		}
		sameID := prior.Project == t.Project && prior.Workspace.ID == w.ID
		oldPath := filepath.Clean(prior.Workspace.Root)
		if prior.GitDelivery == nil {
			// Older tasks kept the caller's spelling. A missing historical mount
			// still owns its recorded path, and cannot block unrelated work.
			if canonical, err := worktreePath(oldPath); err == nil {
				oldPath = canonical
			}
		}
		samePath := path == oldPath || sameWorktree(path, oldPath)
		if !writes && sameID && samePath && *prior.Workspace.Branch == *w.Branch && sameJSON(prior.Workspace.Target, w.Target) && (d == nil || prior.GitDelivery == nil || d.Repository == prior.GitDelivery.Repository) {
			continue
		}
		if sameID {
			return conflict("Workspace ID already belongs to another change.")
		}
		if samePath {
			return conflict("Worktree already belongs to another change.")
		}
		if *prior.Workspace.Branch != *w.Branch {
			continue
		}
		sameRepo := prior.Project == t.Project
		if prior.GitDelivery != nil && prior.GitDelivery.Repository != "" && d != nil {
			sameRepo = prior.GitDelivery.Repository == d.Repository
		}
		if sameRepo {
			return conflict("Work branch already belongs to another change in this repository.")
		}
	}
	if d != nil {
		t.Workspace.Root = path
	}
	return rows.Err()
}

func sameWorktree(a, b string) bool {
	left, err := os.Stat(a)
	if err != nil {
		return false
	}
	right, err := os.Stat(b)
	return err == nil && os.SameFile(left, right)
}

func checkGitSigner(t task, st step, employee string) error {
	d := t.GitDelivery
	if d == nil {
		return nil
	}
	want := d.Acceptor
	switch st.Kind {
	case "review":
		if d.Reviewer != nil {
			want = *d.Reviewer
		} else {
			want = t.Employee
			for _, dep := range st.Depends {
				work := findStep(&t, dep)
				if work != nil && work.Kind == "work" && work.Actor != nil {
					want = *work.Actor
					break
				}
			}
		}
	case "acceptance", "verify_target":
	default:
		return nil
	}
	if employee != want {
		return reject("ineligible", "This employee is not the signer assigned to the Git step.")
	}
	return nil
}
