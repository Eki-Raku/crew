package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"
)

func (s *Store) recordGoal(ctx context.Context, tx *sql.Tx, r request) (string, error) {
	var a struct {
		Project  string    `json:"project_id"`
		Expected int       `json:"expected_revision"`
		Goal     objective `json:"objective"`
	}
	if err := decode(r.Data, &a); err != nil {
		return "", err
	}
	g := a.Goal
	p := a.Project
	if g.Source.Kind != "user" || !validInstant(g.RecordedAt) || !slices.Contains([]string{"fixed", "loop"}, g.Mode) {
		return "", invalid("Objective requires a user source, time and supported mode.")
	}
	h, err := head(ctx, tx, p, "objective", g.ID)
	if err != nil {
		return "", err
	}
	if err := checkRevision(h, a.Expected, g.Revision); err != nil {
		return "", err
	}
	if h != 0 {
		old, err := loadGoal(ctx, tx, p, versionRef{g.ID, h})
		if err != nil {
			return "", err
		}
		if old.Mode != g.Mode {
			return "", conflict("Objective mode is immutable.")
		}
	}
	if err = saveMaterial(ctx, tx, p, "shared", "objective", g.ID, g.Revision, g); err != nil {
		return "", err
	}
	if err = advance(ctx, tx, p, "objective", g.ID, g.Revision); err != nil {
		return "", err
	}
	if err = workEvent(ctx, tx, p, r, "goal.recorded", g); err != nil {
		return "", err
	}
	// Invalidate signed steps under the old version. The immutable event still holds the full old outcome.
	rows, err := rawRows(ctx, tx, "SELECT body FROM tasks WHERE project_id=? AND goal_id=?", p, g.ID)
	if err != nil {
		return "", err
	}
	for _, data := range rows {
		var t task
		if err = json.Unmarshal(data, &t); err != nil {
			return "", err
		}
		t.Objective.Revision = g.Revision
		for i := range t.Steps {
			st := &t.Steps[i]
			if st.State != "pending" && st.State != "claimed" {
				*st = step{ID: st.ID, Revision: st.Revision + 1, Kind: st.Kind, Depends: st.Depends, State: "pending", Evidence: []evidence{}}
			}
		}
		if t.State == "completed" || t.State == "awaiting_acceptance" {
			t.State = "queued"
		}
		if err = saveTask(ctx, tx, t); err != nil {
			return "", err
		}
	}
	runs, err := rawRows(ctx, tx, "SELECT body FROM executions WHERE project_id=? AND json_extract(body,'$.objective.id')=? AND state NOT IN ('exited','failed','stopped')", p, g.ID)
	if err != nil {
		return "", err
	}
	for _, raw := range runs {
		var e execution
		if err = json.Unmarshal(raw, &e); err != nil {
			return "", err
		}
		u := goalUpdate{e.ID, versionRef{g.ID, g.Revision}, "pending", []evidence{}}
		if err = putUpdate(ctx, tx, p, e.ID, "goal.sync", "objective", g.Revision, u); err != nil {
			return "", err
		}
	}
	return g.ID, nil
}

func validatePlan(t task) error {
	if len(t.Rework) != 0 || t.State != "queued" || len(t.Steps) == 0 || len(t.Acceptance) == 0 || !filepath.IsAbs(t.Workspace.Root) {
		return invalid("Tasks require a working directory, acceptance criteria and a queued plan.")
	}
	graph := map[string]step{}
	for _, st := range t.Steps {
		if _, ok := graph[st.ID]; ok || st.Revision != 1 || st.State != "pending" || st.Actor != nil || st.Input != nil || st.Output != nil || st.Execution != nil || st.TargetBefore != nil || len(st.Evidence) != 0 || !slices.Contains([]string{"work", "review", "acceptance", "merge", "verify_target"}, st.Kind) {
			return invalid("Initial delivery steps must be unique, pending and unsigned.")
		}
		graph[st.ID] = st
	}
	visited := map[string]int{}
	var visit func(string) bool
	visit = func(id string) bool {
		st, ok := graph[id]
		if !ok || visited[id] == 1 {
			return false
		}
		if visited[id] == 2 {
			return true
		}
		visited[id] = 1
		seen := map[string]bool{}
		for _, dep := range st.Depends {
			if seen[dep] || !visit(dep) {
				return false
			}
			seen[dep] = true
		}
		visited[id] = 2
		return true
	}
	for _, st := range t.Steps {
		if !visit(st.ID) {
			return invalid("Delivery dependencies must form an acyclic graph.")
		}
		if st.Kind == "merge" {
			var review, accept bool
			for _, d := range st.Depends {
				review = review || graph[d].Kind == "review"
				accept = accept || graph[d].Kind == "acceptance"
			}
			if !review || !accept {
				return invalid("Merge needs both acceptance and review prerequisites.")
			}
		}
	}
	if t.GitDelivery != nil && slices.ContainsFunc(t.Steps, func(st step) bool { return st.Kind == "work" || st.Kind == "merge" }) {
		has := map[string]bool{}
		for _, st := range t.Steps {
			has[st.Kind] = true
			var required string
			switch st.Kind {
			case "review", "acceptance":
				required = "work"
			case "verify_target":
				required = "merge"
			}
			if required != "" && !slices.ContainsFunc(st.Depends, func(id string) bool { return graph[id].Kind == required }) {
				return invalid("Git sign-off must depend on the candidate or merged output it checks.")
			}
		}
		for _, kind := range []string{"work", "acceptance", "review", "merge", "verify_target"} {
			if !has[kind] {
				return invalid("Git delivery requires work, acceptance, review, merge and target verification.")
			}
		}
	}
	return nil
}
func employeeScope(ctx context.Context, tx *sql.Tx, employee, project string) error {
	var scope sql.NullString
	err := tx.QueryRowContext(ctx, "SELECT p.project_id FROM employees e JOIN positions p ON p.id=e.position_id WHERE e.id=?", employee).Scan(&scope)
	if err != nil {
		return noRows(err, "employee")
	}
	if !scope.Valid || scope.String != project {
		return reject("ineligible", "Employee belongs to another project.")
	}
	return nil
}

// Git workspaces and planned merges explicitly identify code delivery. Planning
// and acceptance can still be performed by the project coordinator.
func checkDevelopmentRole(ctx context.Context, tx *sql.Tx, t task, employee, stepKind string) error {
	if stepKind != "work" && stepKind != "merge" {
		return nil
	}
	if t.Workspace.Branch == nil && t.Workspace.Target == nil && !slices.ContainsFunc(t.Steps, func(st step) bool { return st.Kind == "merge" }) {
		return nil
	}
	var level string
	err := tx.QueryRowContext(ctx, "SELECT p.level FROM employees e JOIN positions p ON p.id=e.position_id WHERE e.id=? AND p.project_id=?", employee, t.Project).Scan(&level)
	if err != nil {
		return noRows(err, "project employee")
	}
	if level != "executor" {
		return reject("ineligible", "Assign code development and merge work to a project executor.")
	}
	return nil
}

func (s *Store) planTask(ctx context.Context, tx *sql.Tx, r request) (string, error) {
	var a struct {
		Project string `json:"project_id"`
		Task    task   `json:"task"`
	}
	if err := decode(r.Data, &a); err != nil {
		return "", err
	}
	t := a.Task
	if t.Project != a.Project {
		return "", invalid("Task scope differs from its project.")
	}
	if err := prepareGitTask(ctx, tx, &t); err != nil {
		return "", err
	}
	if err := validatePlan(t); err != nil {
		return "", err
	}
	if r.Op != "mvp.task.plan" {
		if err := employeeScope(ctx, tx, t.Employee, t.Project); err != nil {
			return "", err
		}
	}
	if slices.ContainsFunc(t.Steps, func(st step) bool { return st.Kind == "work" || st.Kind == "merge" }) {
		if err := checkDevelopmentRole(ctx, tx, t, t.Employee, "work"); err != nil {
			return "", err
		}
	}
	g, err := currentGoal(ctx, tx, t.Project, t.Objective)
	if err != nil {
		return "", err
	}
	if g.Mode == "loop" {
		if err = loopAllows(ctx, tx, t); err != nil {
			return "", err
		}
	} else if t.Cycle != nil || t.Stage != nil {
		return "", invalid("A fixed task cannot claim an unrelated cycle.")
	}
	var accepted int
	err = tx.QueryRowContext(ctx, "SELECT count(*) FROM project_materials WHERE project_id=? AND kind='signoff' AND id=? AND revision=?", t.Project, g.ID, g.Revision).Scan(&accepted)
	if err != nil {
		return "", err
	}
	if accepted != 0 {
		return "", conflict("This goal version has been signed off.")
	}
	b, err := json.Marshal(t)
	if err != nil {
		return "", err
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO tasks VALUES(?,?,?,?,?)", t.Project, t.ID, g.ID, t.Employee, string(b))
	if err != nil {
		return "", err
	}
	if err = saveMaterial(ctx, tx, t.Project, "local", "plan", t.ID, 1, t); err != nil {
		return "", err
	}
	return t.ID, workEvent(ctx, tx, t.Project, r, "task.planned", t)
}
func findStep(t *task, id string) *step {
	for i := range t.Steps {
		if t.Steps[i].ID == id {
			return &t.Steps[i]
		}
	}
	return nil
}
func (s *Store) acceptGoal(ctx context.Context, tx *sql.Tx, r request) (string, error) {
	var a signoff
	if err := decode(r.Data, &a); err != nil {
		return "", err
	}
	g, err := currentGoal(ctx, tx, a.Project, a.Objective)
	if err != nil {
		return "", err
	}
	if g.Mode != "fixed" || a.Source.Kind != "user" || len(a.Items) == 0 || len(a.Items) != len(g.Acceptance) {
		return "", invalid("Fixed-goal signoff must cover every original acceptance condition and identify a user decision.")
	}
	remaining := map[string]int{}
	for _, condition := range g.Acceptance {
		remaining[condition]++
	}
	for _, item := range a.Items {
		if remaining[item.Condition] == 0 {
			return "", invalid("Acceptance condition does not belong to this revision.")
		}
		remaining[item.Condition]--
		t, err := taskByID(ctx, tx, a.Project, item.Task)
		if err != nil {
			return "", err
		}
		st := findStep(&t, item.Step.ID)
		if !slices.Contains(t.Acceptance, item.Condition) {
			return "", conflict("The selected task does not cover this acceptance condition.")
		}
		if t.Objective != a.Objective || t.State != "completed" || st == nil || st.Revision != item.Step.Revision || st.Kind != "acceptance" || st.State != "succeeded" || st.Execution == nil || *st.Execution != item.Execution || st.Input == nil || *st.Input != item.Artifact {
			return "", conflict("The accepted task and versioned step must cover this condition.")
		}
		if !slices.ContainsFunc(st.Evidence, func(e evidence) bool {
			return e.ID == item.Evidence && e.Outcome == "passed" && e.Artifact == item.Artifact
		}) {
			return "", invalid("Signoff needs matching passed evidence for this artifact version.")
		}
	}
	var outstanding int
	if err = tx.QueryRowContext(ctx, "SELECT count(*) FROM tasks WHERE project_id=? AND goal_id=? AND json_extract(body,'$.state') NOT IN ('completed','stopped')", a.Project, g.ID).Scan(&outstanding); err != nil {
		return "", err
	}
	if outstanding != 0 {
		return "", conflict("This goal still has unfinished work.")
	}
	if err = saveMaterial(ctx, tx, a.Project, "local", "signoff", g.ID, g.Revision, a); err != nil {
		return "", err
	}
	return g.ID, workEvent(ctx, tx, a.Project, r, "goal.accepted", a)
}

// RecordDecision stores a sourced, immutable project decision. Superseding it uses
// the next revision. Context readers can still locate the earlier text and evidence.
type Decision struct {
	ID        string `json:"id"`
	Revision  int    `json:"revision"`
	Text      string `json:"text"`
	SourceRef string `json:"source_ref"`
}

func (s *Store) RecordDecision(ctx context.Context, projectID string, d Decision) error {
	if d.ID == "" || d.Text == "" || d.SourceRef == "" || d.Revision < 1 {
		return invalid("Incomplete project decision.")
	}
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		v, err := head(ctx, tx, projectID, "decision", d.ID)
		if err != nil {
			return err
		}
		if d.Revision > v+1 {
			return conflict("Decision revision skipped.")
		}
		if err = saveMaterial(ctx, tx, projectID, "shared", "decision", d.ID, d.Revision, d); err != nil {
			return err
		}
		if d.Revision <= v {
			return nil
		}
		return advance(ctx, tx, projectID, "decision", d.ID, d.Revision)
	})
	if err != nil {
		return err
	}
	return s.refreshMaterialRules(ctx, projectID)
}
func readLoop(ctx context.Context, tx *sql.Tx, p, id string) (loop, error) {
	var l loop
	h, err := head(ctx, tx, p, "loop", id)
	if err != nil {
		return l, err
	}
	if h == 0 {
		return l, sql.ErrNoRows
	}
	raw, err := readMaterial(ctx, tx, p, "loop", id, h)
	if err == nil {
		err = json.Unmarshal(raw, &l)
	}
	return l, err
}
func loopAllows(ctx context.Context, tx *sql.Tx, t task) error {
	l, err := readLoop(ctx, tx, t.Project, t.Objective.ID)
	if errors.Is(err, sql.ErrNoRows) {
		return reject("ineligible", "Loop has no current cycle.")
	}
	if err != nil {
		return err
	}
	if l.State != "running" || t.Cycle == nil || t.Stage == nil {
		return reject("ineligible", "Mission or cycle is not running.")
	}
	for _, c := range l.Cycles {
		if c.ID == *t.Cycle && c.Stage == *t.Stage && c.State == "running" {
			return nil
		}
	}
	return conflict("Stage or cycle changed.")
}
