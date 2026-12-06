package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
)

func (s *Store) probe(ctx context.Context, a channelArgs) (ChannelProbeResult, error) {
	var none ChannelProbeResult
	if s.verify == nil {
		return none, reject("unavailable", "No verifier is registered for this channel.")
	}
	p, err := s.verify(ctx, ChannelProbeRequest{ChannelID: a.ID, AppID: a.App, Kind: a.Kind, CredentialRef: a.Ref, CandidateScope: a.CandidateScope, ModelValue: a.ModelValue})
	if ctx.Err() != nil {
		return none, ctx.Err()
	}
	// Native diagnostics may contain credentials. Do not persist or echo their text.
	if err != nil || p.Connection != "verified" {
		if a.ModelValue != "" {
			return none, reject("unavailable", claudeFailureDetail(err))
		}
		return none, reject("unavailable", "Channel authentication could not be verified.")
	}
	if a.ModelValue != "" && (len(p.Models) != 1 || strings.TrimSpace(p.Models[0]) == "") {
		return none, reject("unavailable", "channel_model_unverified")
	}
	models := make(map[string]bool, len(p.Models))
	for _, model := range p.Models {
		if model == "" || models[model] {
			return none, reject("unavailable", "Invalid model catalog from verifier.")
		}
		models[model] = true
	}
	return p, nil
}

func claudeFailureDetail(err error) string {
	if err != nil {
		// Compare the entire adapter code. A wrapped error can include native output.
		switch err.Error() {
		case "native_login_unverified", "authentication_failed":
			return "native_login_unverified"
		case "native_source_unknown":
			return "native_source_unknown"
		case "candidate_changed":
			return "candidate_changed"
		case "rate_limited", "rate_limit":
			return "rate_limited"
		case "model_not_found":
			return "model_not_found"
		case "channel_model_unverified":
			return "channel_model_unverified"
		case "claude_verification_timeout":
			return "claude_verification_timeout"
		case "claude_route_recheck_unverified":
			return "claude_route_recheck_unverified"
		}
	}
	return "claude_verification_unavailable"
}

func (s *Store) write(ctx context.Context, tx *sql.Tx, r request, probe ChannelProbeResult) (string, error) {
	switch r.Op {
	case "execution.stop":
		return requestStop(ctx, tx, r)
	case "goal.record":
		return s.recordGoal(ctx, tx, r)
	case "task.plan":
		return s.planTask(ctx, tx, r)
	case "loop.record":
		return s.recordLoop(ctx, tx, r)
	case "execution.handoff":
		return recordHandoff(ctx, tx, r)
	case "execution.dispatch":
		return s.dispatch(ctx, tx, r)
	case "goal.accept":
		return s.acceptGoal(ctx, tx, r)
	case "employee.configure":
		return s.configure(ctx, tx, r)
	case "session.takeover", "session.handback":
		return changeOwner(ctx, tx, r)
	case "employee.archive":
		var a struct {
			ID       string `json:"employee_id"`
			Archived bool   `json:"archived"`
		}
		if err := decode(r.Data, &a); err != nil {
			return "", err
		}
		res, err := tx.ExecContext(ctx, "UPDATE employees SET archived=? WHERE id=? AND position_id IN (SELECT id FROM positions WHERE level<>'global')", a.Archived, a.ID)
		if err != nil {
			return "", err
		}
		n, err := res.RowsAffected()
		if err == nil && n == 0 {
			err = reject("not_found", "Unknown employee.")
		}
		return a.ID, err
	case "channel.connect":
		a, err := channelInput(r.Data)
		if err != nil {
			return "", err
		}
		return a.ID, saveBinding(ctx, tx, a, probe, 1, true)
	case "channel.reverify":
		a, rev, err := reverifyInput(ctx, tx, r.Data)
		if err != nil {
			return "", err
		}
		return a.ID, saveBinding(ctx, tx, a, probe, rev+1, false)
	case "channel.enable":
		var a struct {
			ID      string `json:"channel_id"`
			Enabled bool   `json:"enabled"`
		}
		if err := decode(r.Data, &a); err != nil {
			return "", err
		}
		res, err := tx.ExecContext(ctx, "UPDATE channels SET enabled=? WHERE id=?", a.Enabled, a.ID)
		if err != nil {
			return "", err
		}
		count, err := res.RowsAffected()
		if err == nil && count == 0 {
			err = reject("not_found", "Unknown channel.")
		}
		return a.ID, err
	case "settings.update":
		var a struct {
			Settings settings `json:"settings"`
			Expected settings `json:"expected_settings"`
		}
		if err := decode(r.Data, &a); err != nil {
			return "", err
		}
		for _, v := range []settings{a.Settings, a.Expected} {
			if v.Quota != "wait" && v.Quota != "find_employee" {
				return "", invalid("Unknown quota policy.")
			}
		}
		res, err := tx.ExecContext(ctx, "UPDATE settings SET quota_policy=?,allow_upload=? WHERE singleton=1 AND quota_policy=? AND allow_upload=?",
			a.Settings.Quota, a.Settings.Upload, a.Expected.Quota, a.Expected.Upload)
		if err != nil {
			return "", err
		}
		count, err := res.RowsAffected()
		if err == nil && count == 0 {
			err = reject("revision_conflict", "Settings changed since they were read.")
		}
		if err == nil && a.Expected.Upload != a.Settings.Upload {
			_, err = tx.ExecContext(ctx, "INSERT OR IGNORE INTO material_git_pending SELECT DISTINCT project_id FROM project_materials WHERE area='shared'")
		}
		return "settings", err
	case "controller.create", "employee.hire":
		return createEmployee(ctx, tx, r)
	case "project.delivery.configure":
		return configureDelivery(ctx, tx, r)
	case "project.create":
		var a projectArgs
		if err := decode(r.Data, &a); err != nil {
			return "", err
		}
		return a.ID, s.createProject(ctx, tx, a)
	default:
		return "", reject("unsupported", "Operation is not provided by this store version.")
	}
}

func createEmployee(ctx context.Context, tx *sql.Tx, r request) (string, error) {
	var a employeeArgs
	if err := decode(r.Data, &a); err != nil {
		return "", err
	}
	system := r.Op == "controller.create"
	if system != (a.ProjectID == "") || a.Config.Revision != 1 || a.Confirmation.Kind != "user" {
		return "", invalid("Initial employee requires its proper scope, configuration revision 1 and user confirmation.")
	}
	// Legacy hire callers still send the group field. The position determines the stored group.
	if !system && !validEmployeeGroup(a.Group) {
		return "", invalid(employeeGroupError)
	}
	var enabled bool
	err := tx.QueryRowContext(ctx, "SELECT enabled FROM channels WHERE id=?", a.Config.ChannelID).Scan(&enabled)
	if err != nil {
		return "", noRows(err, "channel")
	}
	if !enabled {
		return "", reject("ineligible", "Channel is disabled.")
	}
	if _, err = bindingForModel(ctx, tx, a.Config); err != nil {
		return "", err
	}
	if system {
		_, err = tx.ExecContext(ctx, `INSERT INTO positions(id,project_id,parent_id,level,name,grp)
			VALUES(?,NULL,NULL,'controller',?,'management')`, a.PositionID, "controller")
	} else {
		var project sql.NullString
		err = tx.QueryRowContext(ctx, "SELECT project_id FROM positions WHERE id=?", a.PositionID).Scan(&project)
		if errors.Is(err, sql.ErrNoRows) {
			return "", reject("not_found", "Unknown position.")
		}
		if err == nil && (!project.Valid || project.String != a.ProjectID) {
			return "", reject("ineligible", "Position belongs to a different project.")
		}
	}
	if err != nil {
		return "", err
	}
	configJSON, err := json.Marshal(a.Config)
	if err != nil {
		return "", err
	}
	origin, err := json.Marshal(a.Confirmation)
	if err != nil {
		return "", err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO employees(id,name,position_id,channel_id,config,hiring_source) VALUES (?,?,?,?,?,?)`,
		a.ID, a.Name, a.PositionID, a.Config.ChannelID, string(configJSON), string(origin))
	return a.ID, err
}

func (s *Store) createProject(ctx context.Context, tx *sql.Tx, a projectArgs) error {
	if a.Confirmation.Kind != "user" || len(a.Positions) == 0 ||
		!slices.Contains([]string{"project", "daily", "topic"}, a.Kind) || (len(a.Roots) > 0) != (a.Kind == "project") {
		return invalid("Invalid project scope, roots, positions or confirmation.")
	}
	var controller string
	err := tx.QueryRowContext(ctx, "SELECT id FROM positions WHERE level='controller'").Scan(&controller)
	if errors.Is(err, sql.ErrNoRows) {
		return reject("ineligible", "Create the system controller first.")
	}
	if err != nil {
		return err
	}
	if err := validateTree(a, controller); err != nil {
		return err
	}
	roots, err := s.projectRoots(ctx, a)
	if err != nil {
		return err
	}
	encoded, err := json.Marshal(roots)
	if err != nil {
		return err
	}
	origin, err := json.Marshal(a.Confirmation)
	if err != nil {
		return err
	}
	material := materialRoot(roots[0])
	_, err = tx.ExecContext(ctx, "INSERT INTO projects VALUES(?,?,?,?,?,?,?)", a.ID, a.Kind, a.Name, a.Mode, string(encoded), material, string(origin))
	if err != nil {
		return err
	}
	for _, p := range a.Positions {
		prompt, err := cleanPositionPrompt(p.Prompt)
		if err != nil {
			return err
		}
		group, err := requestedGroup(p.Group, positionGroupError)
		if err != nil {
			return err
		}
		if group == "" {
			group = executionGroup
			if p.Level == "coordinator" {
				group = managementGroup
			}
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO positions(id,project_id,parent_id,level,name,prompt,grp) VALUES(?,?,?,?,?,?,?)`,
			p.ID, a.ID, p.ParentID, p.Level, p.Name, prompt, group)
		if err != nil {
			return err
		}
	}
	return s.prepareMaterials(roots[0], a.ID, a.Kind)
}

func validateTree(a projectArgs, controller string) error {
	parents := make(map[string]string, len(a.Positions))
	levels := make(map[string]string, len(a.Positions))
	for _, p := range a.Positions {
		if p.ProjectID != a.ID || p.ID == controller || parents[p.ID] != "" || (p.Level != "coordinator" && p.Level != "executor") {
			return invalid("Duplicate or incorrectly scoped project position.")
		}
		parents[p.ID] = p.ParentID
		levels[p.ID] = p.Level
	}
	resolved := map[string]bool{controller: true}
	for _, p := range a.Positions {
		if p.ParentID == controller && p.Level != "coordinator" || p.ParentID != controller && levels[p.ParentID] != "coordinator" {
			return invalid("Position needs a coordinator parent within its project.")
		}
		path := map[string]bool{}
		for id := p.ID; !resolved[id]; id = parents[id] {
			if path[id] {
				return invalid("Cycle in position tree.")
			}
			path[id] = true
		}
		for id := range path {
			resolved[id] = true
		}
	}
	return nil
}
