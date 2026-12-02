package delivery

import (
	"context"
	"crew.local/runtime/control"
	"crew.local/runtime/domain"
	"errors"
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
func allowedMaterials(p Plan, c string, allow bool) error {
	check := func(files string) error {
		for _, name := range strings.Split(files, "\x00") {
			if (name == ".crew" || strings.HasPrefix(name, ".crew/")) && (!allow || !strings.HasPrefix(name, ".crew/crew-v1/shared/")) {
				return errors.New("project material is outside permitted Git scope")
			}
		}
		return nil
	}
	for _, args := range [][]string{{"ls-files", "--cached", "-z", "--", ".crew"}, {"ls-tree", "-r", "--name-only", "-z", c, "--", ".crew"}} {
		files, err := git(p.Workspace, "", args...)
		if err != nil {
			return err
		}
		if err = check(files); err != nil {
			return err
		}
	}
	commits, err := git(p.Workspace, "", "rev-list", p.Before+".."+c)
	if err != nil {
		return err
	}
	for _, sha := range strings.Fields(commits) {
		files, err := git(p.Workspace, "", "diff-tree", "--no-commit-id", "--root", "-r", "-m", "--no-renames", "--name-only", "-z", sha)
		if err != nil {
			return err
		}
		if err = check(files); err != nil {
			return err
		}
	}
	return nil
}
