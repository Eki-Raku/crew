package projectrun

import (
	"context"
	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

const maxArtifact = 1 << 20

func bounded(path string) ([]byte, error) {
	st, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !st.Mode().IsRegular() || st.Size() > maxArtifact {
		return nil, errors.New("invalid or oversized artifact")
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil || !os.SameFile(opened, st) {
		return nil, errors.New("artifact replaced")
	}
	body, err := io.ReadAll(io.LimitReader(f, maxArtifact+1))
	if err != nil || len(body) > maxArtifact {
		return nil, errors.New("artifact read failed")
	}
	return body, nil
}
func digest(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }
func objectPath(ctx context.Context, s *domain.Store, project, run, version string, create bool) (string, error) {
	if len(version) != 64 || strings.Trim(version, "0123456789abcdef") != "" {
		return "", errors.New("invalid artifact digest")
	}
	v, err := view(ctx, s, project)
	if err != nil {
		return "", err
	}
	dir := v.Project.Material
	if !filepath.IsAbs(dir) {
		return "", errors.New("unresolved project material root")
	}
	for _, part := range []string{"", "crew-v1", "local", "run-artifacts", key(run)} {
		dir = filepath.Join(dir, part)
		if create && part != "" {
			if err := os.Mkdir(dir, 0700); err != nil && !errors.Is(err, os.ErrExist) {
				return "", err
			}
		}
		st, err := os.Lstat(dir)
		if err != nil || !st.IsDir() {
			return "", errors.New("invalid material directory")
		}
	}
	return filepath.Join(dir, version), nil
}

// ReadArtifact resolves only a domain-registered, content-addressed object.
func ReadArtifact(ctx context.Context, s *domain.Store, project, run, id string) ([]byte, error) {
	a, err := s.Artifact(ctx, project, run, id)
	if err != nil {
		return nil, err
	}
	if a.ProjectID != project || a.ExecutionID != run || a.ArtifactID != id {
		return nil, errors.New("artifact binding mismatch")
	}
	if id == "candidate" {
		return readCandidate(ctx, s, a)
	}
	if id != "reply" || a.Locator != "crew:reply:"+key(run) {
		return nil, errors.New("unsupported artifact binding")
	}
	path, err := objectPath(ctx, s, project, run, a.Version, false)
	if err != nil {
		return nil, err
	}
	b, err := bounded(path)
	if err != nil {
		return nil, err
	}
	if digest(b) != a.Version {
		return nil, errors.New("artifact digest mismatch")
	}
	return b, nil
}
func readCandidate(ctx context.Context, s *domain.Store, a domain.ArtifactBinding) ([]byte, error) {
	in, err := s.ExecutionIntent(ctx, a.ProjectID, a.ExecutionID)
	if err != nil {
		return nil, err
	}
	var task struct{ Workspace struct{ Branch *string } }
	if json.Unmarshal(in.Task, &task) != nil || task.Workspace.Branch == nil {
		return nil, errors.New("missing registered Git workspace")
	}
	prefix := "git:" + *task.Workspace.Branch + ":"
	name, ok := strings.CutPrefix(a.Locator, prefix)
	_, hexErr := hex.DecodeString(a.Version)
	if !ok || !filepath.IsLocal(name) || (len(a.Version) != 40 && len(a.Version) != 64) || hexErr != nil {
		return nil, errors.New("invalid candidate binding")
	}
	git := func(args ...string) *exec.Cmd {
		cmd := exec.CommandContext(ctx, "git", append([]string{"--no-replace-objects", "-C", in.WorkspaceRoot}, args...)...)
		cmd.Env = []string{}
		for _, v := range os.Environ() {
			if !strings.HasPrefix(v, "GIT_") {
				cmd.Env = append(cmd.Env, v)
			}
		}
		return cmd
	}
	// Resolve the immutable commit/path first. Only that verified blob is readable.
	ref := a.Version + ":" + filepath.ToSlash(name)
	obj, err := git("rev-parse", "--verify", ref).Output()
	if err != nil {
		return nil, err
	}
	oid := strings.TrimSpace(string(obj))
	typ, err := git("cat-file", "-t", oid).Output()
	if err != nil || strings.TrimSpace(string(typ)) != "blob" {
		return nil, errors.New("candidate blob unavailable")
	}
	size, err := git("cat-file", "-s", oid).Output()
	if err != nil {
		return nil, err
	}
	n, err := strconv.ParseInt(strings.TrimSpace(string(size)), 10, 64)
	if err != nil || n < 0 || n > maxArtifact {
		return nil, errors.New("invalid or oversized artifact")
	}
	body, err := git("cat-file", "blob", oid).Output()
	if err != nil || int64(len(body)) != n {
		return nil, errors.New("candidate read failed")
	}
	return body, nil
}

func archive(ctx context.Context, store *domain.Store, project, run, path string) (domain.ArtifactBinding, error) {
	a := domain.ArtifactBinding{ProjectID: project, ExecutionID: run, ArtifactID: "reply", Locator: "crew:reply:" + key(run)}
	b, err := bounded(path)
	if err != nil {
		return a, err
	}
	a.Version = digest(b)
	dest, err := objectPath(ctx, store, project, run, a.Version, true)
	if err != nil {
		return a, err
	}
	f, err := os.CreateTemp(filepath.Dir(dest), ".object-")
	if err != nil {
		return a, err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(b)
	if err == nil {
		err = f.Sync()
	}
	closed := f.Close()
	if err != nil {
		return a, err
	}
	if closed != nil {
		return a, closed
	}
	if err = os.Link(f.Name(), dest); err != nil && !errors.Is(err, os.ErrExist) {
		return a, err
	}
	saved, err := bounded(dest)
	if err != nil || digest(saved) != a.Version {
		return a, errors.New("archived object invalid")
	}
	return a, store.RegisterArtifact(ctx, a)
}
func Sync(ctx context.Context, store *domain.Store, root, run string) error {
	s, err := execution.Observe(root, run, nil)
	if err != nil {
		return err
	}
	m := s.Request.Managed
	if m == nil || !m.Intent {
		return nil
	}
	var product domain.ArtifactBinding
	state := ""
	evidence := []map[string]any{}
	if len(s.Events) == 0 {
		return nil
	}
	last := s.Events[len(s.Events)-1]
	switch s.State {
	case "delivered":
		a, err := archive(ctx, store, m.Project, run, s.Artifact)
		if err != nil {
			return err
		}
		product = a
		evidence = append(evidence, map[string]any{"id": "output-" + key(run), "source": map[string]string{"kind": "artifact", "ref": a.Locator}, "artifact": map[string]string{"locator": a.Locator, "version": a.Version}, "outcome": "observed", "summary": "Native final output recorded.", "checked_at": last.Time})
		state = "exited"
	case "failed":
		state = "failed"
		if s.FailureCode == "launch_outcome_uncertain" || s.FailureCode == "claim_not_fresh" {
			state = "unknown"
		}
	case "stopped", "stopped_before_launch":
		state = "stopped"
	default:
		return nil
	}
	data, err := json.Marshal(map[string]any{"execution_id": run, "state": state, "detail": s.State + " " + s.FailureCode, "evidence": evidence})
	if err != nil {
		return err
	}
	err = store.RecordExecutionState(ctx, domain.Fact{ProjectID: m.Project, EventID: "host-" + key(run+"/"+state), SourceKind: "runner", SourceRef: s.Request.RunnerID, OccurredAt: &last.Time, Data: data})
	if err != nil {
		return err
	}
	if state == "exited" {
		machine, err := os.ReadFile(filepath.Join(root, ".machine"))
		if err != nil {
			return err
		}
		return completeTextWork(ctx, store, string(machine), m.Project, run, s.Request.RunnerID, product, last.Time)
	}
	return nil
}
