package delivery

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

type physicalDir struct{ Path, Key string }
type binding struct {
	Plan                     Plan
	Workspace, Admin, Common physicalDir
}

func physical(path string) (physicalDir, error) {
	real, err := filepath.EvalSymlinks(path)
	if err != nil {
		return physicalDir{}, err
	}
	file, err := os.Open(real)
	if err != nil {
		return physicalDir{}, err
	}
	defer file.Close()
	key, err := directoryKey(file)
	return physicalDir{real, key}, err
}
func identify(p Plan) (binding, error) {
	b := binding{Plan: p}
	for option, dst := range map[string]*physicalDir{"--show-toplevel": &b.Workspace, "--git-dir": &b.Admin, "--git-common-dir": &b.Common} {
		path, err := git(p.Workspace, "", "rev-parse", "--path-format=absolute", option)
		if err != nil {
			return b, err
		}
		*dst, err = physical(path)
		if err != nil {
			return b, err
		}
	}
	specified, err := physical(p.Workspace)
	if err != nil || specified != b.Workspace {
		return b, errors.New("worktree root required")
	}
	return b, nil
}

// First-write-wins private runner record. A duplicate must match byte for byte.
func immutable(path string, value []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".record-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(value)
	if err == nil {
		err = f.Sync()
	}
	closed := f.Close()
	if err != nil {
		return err
	}
	if closed != nil {
		return closed
	}
	if err = os.Link(f.Name(), path); errors.Is(err, os.ErrExist) {
		b, err := regular(path)
		if err != nil {
			return err
		}
		if !bytes.Equal(b, value) {
			return errors.New("immutable evidence conflict")
		}
		return nil
	}
	return err
}
func regular(path string) ([]byte, error) {
	fi, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !fi.Mode().IsRegular() {
		return nil, errors.New("expected regular evidence")
	}
	return os.ReadFile(path)
}
func verifySignoffs(dir string, s *State) error {
	for _, gate := range []string{"work", "acceptance", "review"} {
		r := s.Receipts[gate]
		saved, err := regular(filepath.Join(dir, "signed-"+gate+".json"))
		if err != nil {
			return err
		}
		var v Receipt
		if json.Unmarshal(saved, &v) != nil || v != r || !v.Passed || v.Candidate != s.Candidate || v.Plan != s.Plan.ID || v.Revision != s.Plan.Revision {
			return errors.New("invalid_signoff")
		}
		b, err := regular(filepath.Join(dir, "evidence-"+r.SHA256))
		if err != nil {
			return err
		}
		if fmt.Sprintf("%x", sha256.Sum256(b)) != r.SHA256 {
			return errors.New("evidence_mismatch")
		}
	}
	return nil
}
func verifyRepo(dir string, p Plan) (binding, error) {
	var expected binding
	b, err := regular(filepath.Join(dir, "binding.json"))
	if err == nil {
		err = json.Unmarshal(b, &expected)
	}
	if err != nil {
		return expected, err
	}
	current, err := identify(p)
	if err != nil || current != expected {
		return expected, errors.New("repository_identity_changed")
	}
	return expected, nil
}

// Git's own checkout registration reserves the destination. Other normal switch
// and worktree-add commands cannot take it while the reference transaction runs.
func guardedUpdate(dir string, s *State, tx string) string {
	b, err := verifyRepo(dir, s.Plan)
	if err != nil {
		return "repository_identity_changed"
	}
	common, err := os.Open(b.Common.Path)
	if err != nil {
		return "repository_identity_changed"
	}
	defer common.Close()
	key, err := directoryKey(common)
	if err != nil || key != b.Common.Key {
		return "repository_identity_changed"
	}
	run := func(input string, args ...string) (string, error) { return pinnedGit(common, input, args...) }
	guard := filepath.Join(dir, "target-guard")
	worktrees, err := run("", "worktree", "list", "--porcelain", "-z")
	if err != nil {
		return "repository_unavailable"
	}
	owns := false
	path := ""
	target := "refs/heads/" + s.Plan.Target
	sameGuard := func(path string) bool {
		a, e := physical(path)
		if e != nil {
			return false
		}
		g, e := physical(guard)
		return e == nil && a == g
	}
	for _, field := range strings.Split(worktrees, "\x00") {
		if strings.HasPrefix(field, "worktree ") {
			path = strings.TrimPrefix(field, "worktree ")
		}
		if field == "branch "+target {
			if !sameGuard(path) {
				return "target_checked_out"
			}
			owns = true
		}
	}
	if !owns {
		if _, err := os.Lstat(guard); !errors.Is(err, os.ErrNotExist) {
			return "guard_requires_reconciliation"
		}
		if _, err := run("", "worktree", "add", "--no-checkout", guard, s.Plan.Target); err != nil {
			return "target_reservation_unavailable"
		}
	}
	// Never force-remove an existing checkout. A dirty private guard remains for inspection.
	defer run("", "worktree", "remove", guard)
	gadmin, err := git(guard, "", "rev-parse", "--absolute-git-dir")
	if err != nil {
		return "guard_requires_reconciliation"
	}
	commonCheck, err := git(guard, "", "rev-parse", "--path-format=absolute", "--git-common-dir")
	if err != nil {
		return "guard_requires_reconciliation"
	}
	actual, err := physical(commonCheck)
	if err != nil || actual != b.Common {
		return "repository_identity_changed"
	}
	guardRel, err := filepath.Rel(b.Common.Path, gadmin)
	if err != nil || !strings.HasPrefix(filepath.ToSlash(guardRel), "worktrees/") {
		return "guard_requires_reconciliation"
	}
	// The private checkout reserves this branch for the duration of the update.
	guardFD, err := os.Open(gadmin)
	if err != nil {
		return "guard_requires_reconciliation"
	}
	defer guardFD.Close()
	head, err := pinnedGit(guardFD, "", "symbolic-ref", "HEAD")
	if err != nil || strings.TrimSpace(head) != target {
		return "guard_requires_reconciliation"
	}
	if _, err = verifyRepo(dir, s.Plan); err != nil {
		return "repository_identity_changed"
	}
	if err = verifySignoffs(dir, s); err != nil {
		return "evidence_unverified"
	}

	if _, err = pinnedGit(common, tx, "update-ref", "--no-deref", "-m", "crew delivery "+s.Plan.ID, "--stdin"); err != nil {
		return "reconcile_required"
	}
	return ""
}

// Worktree verifies the scheduled linked working tree and development branch.
func Worktree(root, id string) (Plan, error) {
	dir, err := location(root, id)
	if err != nil {
		return Plan{}, err
	}
	s, err := Inspect(root, id)
	if err != nil {
		return Plan{}, err
	}
	p := s.Plan
	b, err := verifyRepo(dir, p)
	if err != nil {
		return p, err
	}
	if b.Admin == b.Common {
		return p, errors.New("separate development worktree required")
	}
	head, err := git(p.Workspace, "", "symbolic-ref", "HEAD")
	if err != nil || head != "refs/heads/"+p.Branch {
		return p, errors.New("candidate branch changed")
	}
	return p, nil
}

// Candidate verifies the committed artifact in the scheduled worktree.
func Candidate(root, id string) (Plan, string, error) {
	p, err := Worktree(root, id)
	if err != nil {
		return p, "", err
	}
	c, err := git(p.Workspace, "", "rev-parse", "HEAD")
	if err != nil || !oid.MatchString(c) || c == p.Before {
		return p, "", errors.New("candidate commit not observed")
	}
	if d, err := git(p.Workspace, "", "status", "--porcelain"); err != nil || d != "" {
		return p, "", errors.New("uncommitted candidate changes")
	}
	if typ, err := git(p.Workspace, "", "cat-file", "-t", c+":"+p.Artifact); err != nil || typ != "blob" {
		return p, "", errors.New("candidate artifact missing")
	}
	return p, c, nil
}

// CommitProduct records the one planned product in the dedicated development
// worktree if the native editor could write the product but not Git metadata.
func CommitProduct(root, id string, allowShared bool, files map[string]string) error {
	p, err := Worktree(root, id)
	if err != nil {
		return err
	}
	head, err := git(p.Workspace, "", "rev-parse", "HEAD")
	if err != nil {
		return err
	}
	if err = allowedMaterials(p, head, allowShared, files); err != nil {
		return err
	}
	if !p.Daily || head != p.Before {
		return nil
	}
	want, err := allowedPath(filepath.ToSlash(p.Artifact), allowShared, files)
	if err != nil {
		return err
	}
	if want != "" {
		data, err := regular(filepath.Join(p.Workspace, p.Artifact))
		if err != nil || fmt.Sprintf("%x", sha256.Sum256(data)) != want {
			return fmt.Errorf("%w: %s differs from the registered document", ErrMaterialPolicy, p.Artifact)
		}
	}
	changes, err := gitOutput(p.Workspace, "", "status", "--porcelain=v1", "-z", "--untracked-files=all")
	if err != nil {
		return err
	}
	// Porcelain v1 -z retains the two status columns and the exact path bytes.
	if len(changes) < 4 || changes[2] != ' ' || string(changes[3:]) != p.Artifact+"\x00" {
		return errors.New("expected exactly the planned product change")
	}
	if _, err = git(p.Workspace, "", "--literal-pathspecs", "add", "--", p.Artifact); err != nil {
		return err
	}
	// Pin the exact index tree, including Git's normal clean filters, before
	// publishing its commit to the development branch.
	tree, err := git(p.Workspace, "", "write-tree")
	if err != nil {
		return err
	}
	paths, err := gitOutput(p.Workspace, "", "diff-tree", "-r", "--no-renames", "--name-only", "-z", head, tree)
	if err != nil || string(paths) != p.Artifact+"\x00" {
		return errors.New("expected only the planned product in candidate tree")
	}
	raw, err := gitOutput(p.Workspace, "", "diff-tree", "-r", "--no-renames", "--raw", "--no-abbrev", "-z", head, tree, "--", ".crew")
	if err != nil {
		return err
	}
	if err := checkMaterialDiff(p.Workspace, raw, allowShared, files); err != nil {
		return err
	}
	candidate, err := git(p.Workspace, "", "-c", "user.name="+p.Developer, "-c", "user.email=crew@localhost", "commit-tree", tree, "-p", head, "-m", "Deliver "+p.Artifact)
	if err != nil {
		return err
	}
	_, err = git(p.Workspace, "", "update-ref", "-m", "Deliver "+p.Artifact, "refs/heads/"+p.Branch, candidate, head)
	return err
}

// mergeCheckout uses the registered project's checked-out branch. Normal Git
// updates HEAD, the index and tracked files together. Nothing is stashed or reset.
func mergeCheckout(dir string, s *State) string {
	p := s.Plan
	b, err := verifyRepo(dir, p)
	if err != nil {
		return "repository_identity_changed"
	}
	if !p.Daily || !filepath.IsAbs(p.TargetCheckout) {
		return "target_checkout_unavailable"
	}
	check := func(ref string) string {
		top, err := git(p.TargetCheckout, "", "rev-parse", "--show-toplevel")
		if err != nil {
			return "target_checkout_unavailable"
		}
		expected, err := physical(p.TargetCheckout)
		if err != nil {
			return "target_checkout_unavailable"
		}
		root, err := physical(top)
		if err != nil || root != expected {
			return "target_checkout_unavailable"
		}
		common, err := git(p.TargetCheckout, "", "rev-parse", "--path-format=absolute", "--git-common-dir")
		if err != nil {
			return "repository_identity_changed"
		}
		id, err := physical(common)
		if err != nil || id != b.Common {
			return "repository_identity_changed"
		}
		head, err := git(p.TargetCheckout, "", "symbolic-ref", "HEAD")
		if err != nil || head != "refs/heads/"+p.Target {
			return "target_checkout_changed"
		}
		sha, err := git(p.TargetCheckout, "", "rev-parse", "HEAD")
		if err != nil || sha != ref {
			return "target_changed"
		}
		admin, err := git(p.TargetCheckout, "", "rev-parse", "--absolute-git-dir")
		if err != nil {
			return "target_checkout_unavailable"
		}
		for _, name := range []string{"MERGE_HEAD", "rebase-apply", "rebase-merge", "CHERRY_PICK_HEAD", "REVERT_HEAD", "sequencer", "BISECT_START"} {
			if _, err := os.Lstat(filepath.Join(admin, name)); !errors.Is(err, os.ErrNotExist) {
				return "target_operation_in_progress"
			}
		}
		status, err := gitOutput(p.TargetCheckout, "", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none")
		if err != nil {
			return "target_checkout_unavailable"
		}
		if len(status) != 0 {
			return "target_dirty"
		}
		return ""
	}
	if reason := check(p.Before); reason != "" {
		return reason
	}
	if err := verifySignoffs(dir, s); err != nil {
		return "evidence_unverified"
	}
	if _, err := git(p.TargetCheckout, "", "merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", s.Candidate); err != nil {
		return "target_merge_pending"
	}
	return check(s.Candidate)
}
