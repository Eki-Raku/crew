package delivery

import (
	"bytes"
	"context"
	"crew.local/runtime/control"
	"crew.local/runtime/domain"
	"crypto/sha256"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
)

type Order struct {
	ID        string `json:"step_id"`
	Actor     string `json:"actor_id"`
	Candidate string `json:"candidate"`
	Revision  int    `json:"revision"`
}

func claim(s *State, dir, gate, actor, channel string, store *domain.Store) error {
	if _, exists := s.Orders[gate]; exists {
		return nil
	}
	// The queue item itself is the dispatch effect. This transaction callback is
	// bounded; evidence can arrive many hours later, outside the DB transaction.
	save := func() error {
		if s.Orders == nil {
			s.Orders = map[string]Order{}
		}
		s.Orders[gate] = Order{ID: s.Plan.ID + "/" + gate, Actor: actor, Candidate: s.Candidate, Revision: s.Plan.Revision}
		return control.Save(filepath.Join(dir, "state.json"), s)
	}
	if store == nil || gate == "acceptance" || gate == "verify_target" {
		return save()
	}
	return store.WithDispatchAdmission(context.Background(), s.Plan.Project, actor, channel, save)
}

// ErrMaterialPolicy lets the project bridge record a blocked work outcome.
var ErrMaterialPolicy = errors.New("project_material_blocked: project material is outside the current Git permission")

func allowedPath(path string, allow bool, files map[string]string) (string, error) {
	if path != ".crew" && !strings.HasPrefix(path, ".crew/") {
		return "", nil
	}
	digest := files[path]
	if !allow || !strings.HasPrefix(path, ".crew/crew-v1/shared/") || digest == "" {
		return "", fmt.Errorf("%w: %s", ErrMaterialPolicy, path)
	}
	return digest, nil
}

// Inspect raw object IDs so the checked bytes are the ones Git would deliver.
// Every newly reachable commit matters, including changes reverted before HEAD.
func checkMaterialDiff(ws string, raw []byte, allow bool, files map[string]string) error {
	fields := bytes.Split(raw, []byte{0})
	for i := 0; i < len(fields)-1; i += 2 {
		if i+1 >= len(fields)-1 {
			return errors.New("incomplete Git material change")
		}
		meta := strings.Fields(string(fields[i]))
		if len(meta) != 5 {
			return errors.New("invalid Git material change")
		}
		path := string(fields[i+1])
		want, err := allowedPath(path, allow, files)
		if err != nil {
			return err
		}
		if want == "" || meta[4] == "D" {
			continue
		}
		if meta[1] != "100644" || !oid.MatchString(meta[3]) {
			return fmt.Errorf("%w: %s must be a regular document", ErrMaterialPolicy, path)
		}
		data, err := gitOutput(ws, "", "cat-file", "blob", meta[3])
		if err != nil {
			return err
		}
		if fmt.Sprintf("%x", sha256.Sum256(data)) != want {
			return fmt.Errorf("%w: contents differ from the registered document %s", ErrMaterialPolicy, path)
		}
	}
	return nil
}

func allowedMaterials(p Plan, candidate string, allow bool, files map[string]string) error {
	commits, err := git(p.Workspace, "", "rev-list", p.Before+".."+candidate)
	if err != nil {
		return err
	}
	for _, sha := range strings.Fields(commits) {
		raw, err := gitOutput(p.Workspace, "", "diff-tree", "--no-commit-id", "--root", "-r", "-m", "--no-renames", "--raw", "--no-abbrev", "-z", sha, "--", ".crew")
		if err != nil {
			return err
		}
		if err := checkMaterialDiff(p.Workspace, raw, allow, files); err != nil {
			return err
		}
	}
	return nil
}
