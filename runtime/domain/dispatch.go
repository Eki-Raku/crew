package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"time"
)

type DispatchIntent struct {
	AutomaticQuotaHandoff                                                                                                                                        bool
	Handoff                                                                                                                                                      json.RawMessage
	ProjectID, ExecutionID, EmployeeID, TaskID, StepID, StepKind, WorkspaceID, WorkspaceRoot, Instructions, Model, Harness, ChannelID, CredentialRef, DutyPrompt string
	ConfigRevision, ChannelRevision                                                                                                                              int
	Effort                                                                                                                                                       string                   `json:",omitempty"`
	PositionPrompt                                                                                                                                               string                   `json:",omitempty"`
	MVPAssignment                                                                                                                                                *MVPClaimIdentity        `json:",omitempty"`
	MVPTaskMaterials                                                                                                                                             *mvpTaskMaterialSnapshot `json:",omitempty"`
	ProjectMemory                                                                                                                                                []mvpPublishedMemory     `json:"project_memory,omitempty"`
	Binding                                                                                                                                                      ChannelBinding
	Objective, Task                                                                                                                                              json.RawMessage
}
type ExecutionClaim struct {
	Fresh           bool
	State, RunnerID string
}

// DutyPromptMode describes the input channel of this launch, not the CLI brand.
type DutyPromptMode string

const (
	DutyPromptUnknown  DutyPromptMode = "unknown"
	DutyPromptAtLaunch DutyPromptMode = "at_launch"
	DutyPromptLive     DutyPromptMode = "live"
)

type ArtifactBinding struct{ ProjectID, ExecutionID, ArtifactID, Locator, Version string }

func (s *Store) ExecutionIntent(ctx context.Context, projectID, executionID string) (DispatchIntent, error) {
	var d DispatchIntent
	var b []byte
	err := s.db.QueryRowContext(ctx, "SELECT intent FROM executions WHERE project_id=? AND id=?", projectID, executionID).Scan(&b)
	if err == nil {
		err = json.Unmarshal(b, &d)
	}
	return d, noRows(err, "execution intent")
}
func terminal(state string) bool { return state == "exited" || state == "failed" || state == "stopped" }
func eligibility(ctx context.Context, tx *sql.Tx, project, employee string) (config, ChannelBinding, error) {
	var c config
	var b ChannelBinding
	var blob []byte
	var archived, enabled bool
	var scope sql.NullString
	err := tx.QueryRowContext(ctx, "SELECT p.project_id,e.config,e.archived,c.enabled FROM employees e JOIN positions p ON p.id=e.position_id JOIN channels c ON c.id=e.channel_id WHERE e.id=?", employee).Scan(&scope, &blob, &archived, &enabled)
	if err != nil {
		return c, b, noRows(err, "employee")
	}
	if scope.String != project || archived || !enabled {
		return c, b, reject("ineligible", "Employee or channel is not eligible in this project.")
	}
	if err = json.Unmarshal(blob, &c); err != nil {
		return c, b, err
	}
	b, err = bindingForModel(ctx, tx, c)
	if err != nil {
		return c, b, err
	}
	_, status, err := quotaAt(ctx, tx, b, c.Model)
	if err == nil && status == "exhausted" {
		err = reject("ineligible", "Channel quota is exhausted. Wait for a verified recovery or use a recorded handoff.")
	}
	return c, b, err
}
func (s *Store) dispatch(ctx context.Context, tx *sql.Tx, r request) (string, error) {
	return s.reserve(ctx, tx, r, "")
}

// quotaFrom is set only by the transaction that closes a confirmed waiting run.
func (s *Store) reserve(ctx context.Context, tx *sql.Tx, r request, quotaFrom string) (string, error) {
	return s.reserveWithBinding(ctx, tx, r, quotaFrom, nil)
}

func (s *Store) reserveWithBinding(ctx context.Context, tx *sql.Tx, r request, quotaFrom string, local *ChannelBinding) (string, error) {
	var a dispatchArgs
	if err := decode(r.Data, &a); err != nil {
		return "", err
	}
	p := a.Project
	t, err := taskByID(ctx, tx, p, a.Task)
	if err != nil {
		return "", err
	}
	g, err := currentGoal(ctx, tx, p, a.Objective)
	if err != nil {
		return "", err
	}
	if t.Objective != a.Objective || t.State == "completed" || t.State == "stopped" {
		return "", conflict("Task does not match current objective or is finished.")
	}
	if g.Mode == "loop" {
		if err = loopAllows(ctx, tx, t); err != nil {
			return "", err
		}
	}
	st := findStep(&t, a.Step.ID)
	if st == nil || st.Revision != a.Step.Revision {
		return "", conflict("Unknown or superseded step.")
	}
	if (st.State != "pending" && st.State != "failed") || (st.State == "pending" && st.Execution != nil) {
		return "", reject("reconcile_required", "Step already has a receipt or unresolved execution.")
	}
	for _, id := range st.Depends {
		if dep := findStep(&t, id); dep == nil || dep.State != "succeeded" {
			return "", reject("ineligible", "Prerequisite is unfinished.")
		}
	}
	if err = checkGitSigner(t, *st, a.Employee); err != nil {
		return "", err
	}
	if err = checkDevelopmentRole(ctx, tx, t, a.Employee, st.Kind); err != nil {
		return "", err
	}
	var c config
	var binding ChannelBinding
	var employeeChannel string
	if local != nil {
		c, employeeChannel, err = mvpExecutionConfig(ctx, tx, p, a.Employee)
		binding = *local
		if err == nil && (binding.ChannelID != c.ChannelID || binding.AppID != c.Harness) {
			err = conflict("Employee channel changed.")
		}
	} else {
		c, binding, err = eligibility(ctx, tx, p, a.Employee)
	}
	if err != nil {
		return "", err
	}
	if c.Revision != a.ConfigRevision {
		return "", conflict("Employee configuration changed.")
	}
	var positionPrompt string
	if err = tx.QueryRowContext(ctx, `SELECT p.prompt FROM employees e JOIN positions p ON p.id=e.position_id
		WHERE e.id=?`, a.Employee).Scan(&positionPrompt); err != nil {
		return "", err
	}
	var busy int
	if err = tx.QueryRowContext(ctx, "SELECT count(*) FROM executions WHERE employee_id=? AND state NOT IN ('exited','failed','stopped')", a.Employee).Scan(&busy); err != nil {
		return "", err
	}
	if busy != 0 {
		return "", reject("employee_busy", "Employee already has an active or unresolved execution.")
	}
	var attempt int
	err = tx.QueryRowContext(ctx, "SELECT coalesce(max(attempt),0)+1 FROM executions WHERE project_id=? AND task_id=? AND step_id=? AND step_revision=?", p, t.ID, st.ID, st.Revision).Scan(&attempt)
	if err != nil {
		return "", err
	}
	packet, auto, err := dispatchHandoff(ctx, tx, t, &a, c, binding, quotaFrom)
	if err != nil {
		return "", err
	}
	if auto && (a.Previous == nil || quotaFrom != *a.Previous) {
		return "", reject("reconcile_required", "Use the original native exit receipt to reserve a quota continuation.")
	}
	if st.Kind != "review" && st.Kind != "acceptance" && !(t.GitDelivery != nil && st.Kind == "verify_target") && a.Employee != t.Employee {
		if packet == nil || a.Previous == nil || (local == nil && (st.Execution == nil || *st.Execution != *a.Previous)) {
			return "", reject("ineligible", "Replacing the task owner requires its latest execution handoff.")
		}
		t.Employee = a.Employee
	}
	if attempt > 1 {
		var prev string
		err = tx.QueryRowContext(ctx, "SELECT id FROM executions WHERE project_id=? AND task_id=? AND step_id=? AND step_revision=? ORDER BY attempt DESC LIMIT 1", p, t.ID, st.ID, st.Revision).Scan(&prev)
		if err != nil {
			return "", err
		}
		if a.Previous == nil || *a.Previous != prev {
			return "", conflict("Retry must identify the previous attempt.")
		}
	}
	ob, _ := json.Marshal(g)
	tb, _ := json.Marshal(t)
	// Keep the raw employee config for revision checks while freezing the effective duty for launch.
	d := DispatchIntent{
		AutomaticQuotaHandoff: auto, Handoff: packet,
		ProjectID: p, ExecutionID: a.Run, EmployeeID: a.Employee, TaskID: t.ID, StepID: st.ID, StepKind: st.Kind,
		WorkspaceID: t.Workspace.ID, WorkspaceRoot: t.Workspace.Root, Instructions: t.stepInstructions(*st),
		Model: c.Model, Harness: c.Harness, ChannelID: c.ChannelID, Effort: c.Effort,
		CredentialRef: binding.CredentialRef, ChannelRevision: binding.Revision, Binding: binding,
		PositionPrompt: positionPrompt, DutyPrompt: EffectiveDuty(positionPrompt, c.Duty), ConfigRevision: c.Revision,
		Objective: ob, Task: tb,
	}
	if local != nil {
		d.MVPAssignment, err = mvpClaimIdentity(ctx, tx, t.Project, t.ID, a.Employee)
		if err != nil {
			return "", err
		}
		decisions, err := materialList(ctx, tx, p, "decision", true)
		if err != nil {
			return "", err
		}
		if len(decisions) > 0 {
			recorded, err := json.Marshal(decisions)
			if err != nil {
				return "", err
			}
			d.Instructions = "当前项目决定（含来源及版本）：\n" + string(recorded) + "\n\n" + d.Instructions
		}
		if err := mvpFreezeProjectMemory(ctx, tx, p, &d); err != nil {
			return "", err
		}
	}
	if err := mvpFreezeTaskMaterials(ctx, tx, &d); err != nil {
		return "", err
	}
	if packet != nil {
		d.Instructions += "\n\n任务交接记录：\n" + string(packet) + "\n目标与约束：\n" + string(ob)
	}
	run := execution{ID: a.Run, Project: p, Task: t.ID, Step: a.Step, Attempt: attempt, Employee: a.Employee, Config: c, ChannelRevision: binding.Revision, Objective: t.Objective, Cycle: t.Cycle, Stage: t.Stage, Workspace: t.Workspace.ID, State: "reserved", Previous: a.Previous}
	run.LocalSubscription = binding.LocalSubscription
	run.EmployeeChannel = employeeChannel
	intent, _ := json.Marshal(d)
	body, _ := json.Marshal(run)
	_, err = tx.ExecContext(ctx, "INSERT INTO executions(id,project_id,task_id,step_id,step_revision,employee_id,attempt,state,effective_revision,intent,body) VALUES(?,?,?,?,?,?,?,?,?,?,?)", a.Run, p, t.ID, st.ID, st.Revision, a.Employee, attempt, "reserved", t.Objective.Revision, string(intent), string(body))
	if err != nil {
		return "", err
	}
	if d.MVPTaskMaterials != nil && len(d.MVPTaskMaterials.References) > 0 {
		_, err = tx.ExecContext(ctx, `INSERT INTO mvp_execution_material_refs(project_id,task_id,execution_id,material_id,revision)
			SELECT project_id,task_id,?,material_id,revision FROM mvp_task_material_refs WHERE project_id=? AND task_id=?`, a.Run, p, t.ID)
		if err != nil {
			return "", err
		}
	}
	st.State = "claimed"
	// A merge receipt is claimed only once the host has pinned both Git refs.
	// The execution reservation already fences this step in the meantime.
	if st.Kind == "merge" {
		st.State = "pending"
	}
	st.Execution = &a.Run
	st.Actor = &a.Employee
	t.State = "running"
	if err = saveTask(ctx, tx, t); err != nil {
		return "", err
	}
	return a.Run, workEvent(ctx, tx, p, r, "execution.reserved", object{"execution": run})
}
func canStart(ctx context.Context, tx *sql.Tx, e execution) error {
	var binding ChannelBinding
	if e.LocalSubscription {
		if err := mvpPinnedEmployee(ctx, tx, e); err != nil {
			return err
		}
	} else {
		c, verified, err := eligibility(ctx, tx, e.Project, e.Employee)
		if err != nil {
			return err
		}
		binding = verified
		if e.ChannelRevision == 0 || binding.Revision != e.ChannelRevision {
			return conflict("Dispatch channel verification changed. Reconcile the reservation before starting.")
		}
		if c != e.Config {
			return conflict("Dispatch configuration must be reconciled before start.")
		}
	}
	g, err := currentGoal(ctx, tx, e.Project, e.Objective)
	if err != nil {
		return err
	}
	t, err := taskByID(ctx, tx, e.Project, e.Task)
	if err != nil {
		return err
	}
	if t.Objective != e.Objective {
		return conflict("Task target changed.")
	}
	st := findStep(&t, e.Step.ID)
	if st == nil || st.Revision != e.Step.Revision || st.Execution == nil || *st.Execution != e.ID {
		return conflict("Step is no longer owned by this execution.")
	}
	if err = checkGitSigner(t, *st, e.Employee); err != nil {
		return err
	}
	if err = checkDevelopmentRole(ctx, tx, t, e.Employee, st.Kind); err != nil {
		return err
	}
	if e.Previous != nil && !e.LocalSubscription {
		if err = checkContinuationStart(ctx, tx, e, binding); err != nil {
			return err
		}
	}
	if g.Mode == "loop" {
		return loopAllows(ctx, tx, t)
	}
	return nil
}
func (s *Store) ClaimExecution(ctx context.Context, projectID, executionID, runnerID string) (ExecutionClaim, error) {
	return s.ClaimExecutionWithDutyMode(ctx, projectID, executionID, runnerID, DutyPromptUnknown)
}

// ClaimExecutionWithDutyMode pins the actual adapter mode only on the first
// successful claim. Replaying a claim never changes how future edits are routed.
func (s *Store) ClaimExecutionWithDutyMode(ctx context.Context, projectID, executionID, runnerID string, mode DutyPromptMode) (ExecutionClaim, error) {
	var claim ExecutionClaim
	if runnerID == "" {
		return claim, invalid("Runner identity is required.")
	}
	if mode != DutyPromptUnknown && mode != DutyPromptAtLaunch && mode != DutyPromptLive {
		return claim, invalid("Unknown duty prompt delivery mode.")
	}
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		e, err := runByID(ctx, tx, projectID, executionID)
		if err != nil {
			return err
		}
		claim.State = e.State
		if e.Runner != nil {
			claim.RunnerID = *e.Runner
			if claim.RunnerID == runnerID {
				return launchDenial(ctx, tx, e, false, nil)
			}
			return nil
		}
		if e.State != "reserved" {
			return launchDenial(ctx, tx, e, false, reject("reconcile_required", "Run was already handled."))
		}
		if err = canStart(ctx, tx, e); err != nil {
			return err
		}
		e.Runner = &runnerID
		claim = ExecutionClaim{true, e.State, runnerID}
		if _, err = tx.ExecContext(ctx, "UPDATE executions SET claimed_by=?,duty_prompt_mode=? WHERE id=? AND claimed_by IS NULL", runnerID, mode, e.ID); err != nil {
			return err
		}
		return saveRun(ctx, tx, e)
	})
	return claim, err
}

// Durably consume the launch attempt before touching the outside world. A crash
// on either side of the callback requires host reconciliation, never a blind retry.
func (s *Store) WithExecutionAdmission(ctx context.Context, p, id, runner string, start func() error) error {
	if runner == "" || start == nil {
		return invalid("Missing runner or launch callback.")
	}
	if err := s.consumeLaunchAttempt(ctx, p, id, runner); err != nil {
		return err
	}
	return s.startAfterClaim(ctx, p, id, runner, start)
}

func (s *Store) consumeLaunchAttempt(ctx context.Context, p, id, runner string) error {
	return s.transaction(ctx, func(tx *sql.Tx) error {
		e, err := runByID(ctx, tx, p, id)
		if err != nil {
			return err
		}
		if e.Runner == nil || *e.Runner != runner {
			return reject("reconcile_required", "No fresh claim for this runner.")
		}
		if e.State != "reserved" {
			return launchDenial(ctx, tx, e, false, reject("reconcile_required", "Execution is no longer reserved."))
		}
		if err = canStart(ctx, tx, e); err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx, "UPDATE executions SET launch_attempted=1 WHERE id=? AND launch_attempted=0", id)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return reject("reconcile_required", "Launch may already have occurred.")
		}
		e.State = "starting"
		if err = saveRun(ctx, tx, e); err != nil {
			return err
		}
		return appendLocal(ctx, tx, p, eventKey("launch", id), "execution.state", "runner", runner, object{"execution_id": id, "state": "starting", "detail": "Launch intent consumed.", "evidence": []evidence{}})
	})
}

func (s *Store) startAfterClaim(ctx context.Context, p, id, runner string, start func() error) error {
	return s.transaction(ctx, func(tx *sql.Tx) error {
		e, err := runByID(ctx, tx, p, id)
		if err != nil {
			return err
		}
		if e.Runner == nil || *e.Runner != runner {
			return conflict("Execution changed before launch.")
		}
		if e.State != "starting" {
			return launchDenial(ctx, tx, e, true, conflict("Execution changed before launch."))
		}
		if err = canStart(ctx, tx, e); err != nil {
			return err
		}
		return start()
	})
}
func (s *Store) RegisterArtifact(ctx context.Context, a ArtifactBinding) error {
	if slices.Contains([]string{a.ProjectID, a.ExecutionID, a.ArtifactID, a.Locator, a.Version}, "") {
		return invalid("Incomplete artifact identity.")
	}
	return s.transaction(ctx, func(tx *sql.Tx) error {
		e, err := runByID(ctx, tx, a.ProjectID, a.ExecutionID)
		if err != nil {
			return err
		}
		if e.Runner == nil || e.State == "reserved" {
			return reject("ineligible", "Artifact has no claimed execution.")
		}
		if err = saveMaterial(ctx, tx, a.ProjectID, "local", "artifact", eventKey(a.ExecutionID, a.ArtifactID), 1, a); err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx, "INSERT INTO artifacts VALUES(?,?,?,?,?) ON CONFLICT(project_id,execution_id,artifact_id) DO NOTHING", a.ProjectID, a.ExecutionID, a.ArtifactID, a.Locator, a.Version)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil || n == 0 {
			return err
		}
		return appendLocal(ctx, tx, a.ProjectID, eventKey("artifact", a.ExecutionID, a.ArtifactID), "artifact.registered", "runner", *e.Runner, object{"project_id": a.ProjectID, "execution_id": a.ExecutionID, "artifact_id": a.ArtifactID, "locator": a.Locator, "version": a.Version})
	})
}
func (s *Store) Artifact(ctx context.Context, p, run, id string) (ArtifactBinding, error) {
	a := ArtifactBinding{ProjectID: p, ExecutionID: run, ArtifactID: id}
	err := s.db.QueryRowContext(ctx, "SELECT locator,version FROM artifacts WHERE project_id=? AND execution_id=? AND artifact_id=?", p, run, id).Scan(&a.Locator, &a.Version)
	return a, noRows(err, "execution artifact")
}

func bindDomainRun(ctx context.Context, tx *sql.Tx, b SessionBinding) (bool, error) {
	e, err := fetchJSON[execution](ctx, tx, "SELECT body FROM executions WHERE id=?", b.ExecutionID)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return true, err
	}
	if e.Project != b.ProjectID || e.Employee != b.EmployeeID || e.Config.Harness != b.Harness || e.Runner == nil || *e.Runner != b.RunnerID {
		return true, conflict("Binding does not match the reserved execution.")
	}
	if e.ChannelRevision > 0 || e.LocalSubscription {
		intent, err := fetchJSON[DispatchIntent](ctx, tx, "SELECT intent FROM executions WHERE id=?", e.ID)
		if err != nil {
			return true, err
		}
		if b.ProviderScope != intent.Binding.ProviderScope {
			return true, conflict("Native account differs from the reserved channel verification.")
		}
	}
	if e.Session != nil {
		if *e.Session != b.SessionID || e.Upstream == nil || *e.Upstream != b.UpstreamRef {
			return true, conflict("Execution already has a different native identity.")
		}
		return true, nil
	}
	// The native identity can arrive after a user stop, even after the host
	// has reported the terminal outcome. Preserve the observed state in both cases.
	switch e.State {
	case "starting", "running":
		e.State = "running"
	case "stop_requested", "exited", "failed", "stopped":
		var attempted bool
		if err = tx.QueryRowContext(ctx, "SELECT launch_attempted FROM executions WHERE id=?", e.ID).Scan(&attempted); err != nil {
			return true, err
		}
		if !attempted {
			return true, conflict("An unstarted execution cannot bind a native session.")
		}
	default:
		return true, conflict("Native start must follow a consumed launch attempt.")
	}
	e.Session = &b.SessionID
	e.Upstream = &b.UpstreamRef
	if !terminal(e.State) {
		now := time.Now().UTC().Format(time.RFC3339Nano)
		e.Confirmed = &now
	}
	return true, saveRun(ctx, tx, e)
}
