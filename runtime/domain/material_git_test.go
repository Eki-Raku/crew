package domain

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestCommittedMaterialRulesRecoverOnReplayAndUpgrade(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	machine := filepath.Join(dir, "machine")
	s := openStore(t, machine, fixtureVerifier)
	initializeTeam(t, s)
	main := filepath.Join(dir, "project")
	if err := os.Mkdir(main, 0700); err != nil {
		t.Fatal(err)
	}
	git(t, main, "init", "-q")
	req(t, s, "create", "project.create", projectInput("p", "project", []string{main}), "")
	req(t, s, "allow", "settings.update", object{"expected_settings": settings{"wait", false}, "settings": settings{"wait", true}}, "")
	g := makeGoal("g", "fixed", "Keep committed goal readable")
	command := payload(t, "record", "goal.record", object{"project_id": "p", "expected_revision": 0, "objective": g})
	rules := filepath.Join(main, ".crew", "crew-v1", ".gitignore")
	foreign := []byte("# user-owned rule\n*\n")
	if err := os.WriteFile(rules, foreign, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Call(ctx, command); err == nil {
		t.Fatal("expected a recoverable projection error")
	}
	if current, err := os.ReadFile(rules); err != nil || !bytes.Equal(current, foreign) {
		t.Fatal("overwrote foreign rules")
	}
	if got := req(t, s, "read", "project.read", object{"project_id": "p"}, "").Data["objectives"].([]any); len(got) != 1 {
		t.Fatal(got)
	}
	if err := os.WriteFile(rules, []byte(closedMaterialRules), 0600); err != nil {
		t.Fatal(err)
	}
	call(t, s, command, "")
	doc := sharedMaterialPrefix + hash(asJSON(t, g)) + ".json"
	if files := git(t, main, "ls-files", "--others", "--exclude-standard"); files != doc {
		t.Fatal("replay did not publish the approved path", files)
	}
	// A v6 store saved its upload preference but always ignored the entire namespace.
	if _, err := s.db.Exec("DROP TRIGGER material_git_published; DROP TABLE material_git_pending; PRAGMA user_version=6"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(rules, []byte(closedMaterialRules), 0600); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = openStore(t, machine, nil)
	if files := git(t, main, "ls-files", "--others", "--exclude-standard"); files != doc {
		t.Fatal("existing enabled project was not repaired on upgrade", files)
	}
	if err := s.RecordDecision(ctx, "p", Decision{ID: "d", Revision: 1, Text: "Use the signed revision", SourceRef: "user-note"}); err != nil {
		t.Fatal(err)
	}
	if err := s.WithProjectGitPolicy(ctx, "p", func(allow bool, docs map[string]string) error {
		if !allow || len(docs) != 2 {
			t.Fatalf("wrong scope: allow=%v, docs=%v", allow, docs)
		}
		for name, digest := range docs {
			raw, err := os.ReadFile(filepath.Join(main, filepath.FromSlash(name)))
			if err != nil || hash(raw) != digest {
				t.Fatal(name, err)
			}
			git(t, main, "add", "--", name)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}
