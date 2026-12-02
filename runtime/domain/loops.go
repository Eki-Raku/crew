package domain

import (
	"context"
	"database/sql"
	"errors"
	"slices"
)

func evidenceKey(e evidence) string {
	return eventKey(e.Source.Kind, e.Source.Ref, e.Artifact.Locator, e.Artifact.Version)
}
func loopEvidence(l loop) map[string]bool {
	seen := map[string]bool{}
	for _, c := range l.Cycles {
		for _, list := range [][]evidence{c.Observations, c.Feedback} {
			for _, e := range list {
				seen[evidenceKey(e)] = true
			}
		}
	}
	return seen
}
func containsPrior(old, new []evidence) bool {
	if len(new) < len(old) {
		return false
	}
	for i := range old {
		if !sameJSON(old[i], new[i]) {
			return false
		}
	}
	return true
}

func (s *Store) recordLoop(ctx context.Context, tx *sql.Tx, r request) (string, error) {
	var a struct {
		Project  string `json:"project_id"`
		Expected int    `json:"expected_revision"`
		Loop     loop   `json:"loop"`
	}
	if err := decode(r.Data, &a); err != nil {
		return "", err
	}
	p, l := a.Project, a.Loop
	g, err := currentGoal(ctx, tx, p, l.Mission)
	if err != nil {
		return "", err
	}
	if g.Mode != "loop" || !slices.Contains([]string{"running", "waiting", "blocked", "paused", "stopped"}, l.State) {
		return "", invalid("Expected a Loop mission and valid lifecycle state.")
	}
	old, err := readLoop(ctx, tx, p, g.ID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	if err = checkRevision(old.Revision, a.Expected, l.Revision); err != nil {
		return "", err
	}
	if old.State == "stopped" || len(l.Cycles) < len(old.Cycles) {
		return "", conflict("A stopped mission or historical cycle cannot be rewritten.")
	}
	previousEvidence := loopEvidence(old)
	ids := map[string]bool{}
	active := 0
	newStage := false
	fresh := false
	for i, c := range l.Cycles {
		if ids[c.ID] || c.Stage.Revision < 1 || c.Mission.ID != g.ID || c.Revision < 1 || !slices.Contains([]string{"planned", "running", "waiting", "completed", "stopped"}, c.State) {
			return "", invalid("Invalid or duplicate mission cycle.")
		}
		ids[c.ID] = true
		if c.State == "running" {
			active++
			// A newly opened cycle or revised stage must have a factual trigger,
			// even when the mission continues without an intermediate wait.
			newStage = newStage || i >= len(old.Cycles) || old.Cycles[i].Stage != c.Stage || old.Cycles[i].State != "running"
		}
		if i < len(old.Cycles) {
			prev := old.Cycles[i]
			if sameJSON(prev, c) {
				continue
			}
			if prev.ID != c.ID || prev.State == "completed" || prev.State == "stopped" || c.Revision != prev.Revision+1 || !containsPrior(prev.Observations, c.Observations) || !containsPrior(prev.Feedback, c.Feedback) {
				return "", conflict("Cycle history and its observed evidence are immutable.")
			}
			if c.Stage.ID == prev.Stage.ID && (c.Stage.Revision < prev.Stage.Revision || c.Stage.Revision > prev.Stage.Revision+1 || c.StageGoal != prev.StageGoal && c.Stage == prev.Stage) {
				return "", conflict("Changed stage needs a new stage revision.")
			}
		} else if c.Revision != 1 {
			return "", invalid("New cycles start at revision one.")
		}
		if c.Mission != l.Mission {
			return "", conflict("Changed cycles must reference the current mission.")
		}
		if c.State == "completed" {
			if len(c.Feedback) == 0 {
				return "", invalid("Completing a cycle requires feedback.")
			}
			var pending int
			if err = tx.QueryRowContext(ctx, "SELECT count(*) FROM tasks WHERE project_id=? AND goal_id=? AND json_extract(body,'$.cycle_id')=? AND json_extract(body,'$.state') NOT IN ('completed','stopped')", p, g.ID, c.ID).Scan(&pending); err != nil {
				return "", err
			}
			if pending != 0 {
				return "", conflict("Cycle has unfinished tasks.")
			}
		}
		for _, items := range [][]evidence{c.Observations, c.Feedback} {
			if err = registerEvidence(ctx, tx, p, items); err != nil {
				return "", err
			}
			for _, e := range items {
				if !previousEvidence[evidenceKey(e)] && (e.Outcome == "observed" || e.Outcome == "passed") {
					fresh = true
				}
			}
		}
	}
	if active > 1 {
		return "", invalid("Only one cycle may run in a mission at once.")
	}
	if l.State == "running" && active == 0 {
		l.State = "waiting"
	}
	if old.Revision > 0 && l.State == "running" && !fresh && (old.State == "waiting" || newStage) {
		return "", conflict("The next cycle or stage needs new observed facts or feedback. Record a waiting trigger if none is available.")
	}
	if l.State == "waiting" && len(l.Cycles) > 0 && l.Cycles[len(l.Cycles)-1].Next == nil {
		return "", invalid("Waiting mission needs a next trigger.")
	}
	if err = saveMaterial(ctx, tx, p, "local", "loop", g.ID, l.Revision, l); err != nil {
		return "", err
	}
	if err = advance(ctx, tx, p, "loop", g.ID, l.Revision); err != nil {
		return "", err
	}
	return g.ID, workEvent(ctx, tx, p, r, "loop.recorded", l)
}
