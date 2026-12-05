// Package execution binds one immutable dispatch to one detached worker.
// Root is a caller-owned private directory shared by all observers of a project.
package execution

import (
	"bufio"
	"bytes"
	"context"
	"crew.local/runtime/discovery"
	"crew.local/runtime/domain"
	"crew.local/runtime/internal/projectdata"
	q "crew.local/runtime/internal/quotareading"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

type Request struct {
	ClaimBeforeWork   bool   `json:"claim_before_work,omitempty"`
	LocalSubscription bool   `json:"local_subscription,omitempty"`
	ProviderRef       string `json:"provider_ref,omitempty"`
	provider          providerRoute
	claudeKeySource   string
	claudeAccountRef  string
	QuotaGroupID      string      `json:"quota_group_id,omitempty"`
	WorktreeWrite     bool        `json:"worktree_write,omitempty"`
	ChannelRevision   int         `json:"channel_revision,omitempty"`
	ExecutableVersion string      `json:"executable_version,omitempty"`
	Fingerprint       string      `json:"executable_fingerprint,omitempty"`
	Managed           *ManagedRun `json:"managed,omitempty"`
	Task              string      `json:"task,omitempty"`
	ChatID            string      `json:"chat_id,omitempty"`
	ResumeSession     string      `json:"resume_session,omitempty"`
	Run               string      `json:"run"`
	Workspace         string      `json:"workspace"`
	Prompt            string      `json:"prompt"`
	Harness           string      `json:"harness,omitempty"`
	Model             string      `json:"model,omitempty"`
	Effort            string      `json:"effort,omitempty"`
	RoutineID         string      `json:"routine_id,omitempty"`
	DutyPrompt        string      `json:"duty_prompt,omitempty"`
	ChannelID         string      `json:"channel_id,omitempty"`
	RunnerID          string      `json:"runner_id,omitempty"`
	ProviderScope     string      `json:"provider_scope,omitempty"`
	Executable        string      `json:"executable,omitempty"`
}
type Event struct {
	Time         time.Time `json:"time"`
	Source       string    `json:"source"`
	Type         string    `json:"type"`
	ID           string    `json:"id,omitempty"`
	PID          int       `json:"pid,omitempty"`
	TimeBasis    string    `json:"time_basis,omitempty"`
	SourceOffset string    `json:"source_offset,omitempty"`
}
type Snapshot struct {
	Request      Request      `json:"request"`
	Events       []Event      `json:"events"`
	ObservedAt   time.Time    `json:"observed_at"`
	Gaps         []Gap        `json:"gaps,omitempty"`
	GapFrom      *time.Time   `json:"gap_from,omitempty"`
	Session      string       `json:"session,omitempty"`
	State        string       `json:"last_confirmed_state"`
	Stop         *StopRequest `json:"stop_request,omitempty"`
	FailureCode  string       `json:"failure_code,omitempty"`
	Failure      *Failure     `json:"failure,omitempty"`
	FailureEvent *Event       `json:"-"`
	Artifact     string       `json:"artifact,omitempty"`
}

var validID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)

func directory(root, run string) (string, error) {
	if !filepath.IsAbs(root) || !validID.MatchString(run) {
		return "", errors.New("absolute storage root and valid run ID required")
	}
	return filepath.Join(root, run), nil
}

// publish creates an immutable record atomically without replacing a previous record.
func publish(path string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".pending-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Link(f.Name(), path)
}

// Start is idempotent. A dispatch with uncertain launch status is never reissued.
func Start(root, worker string, r Request) error {
	dir, err := directory(root, r.Run)
	if err != nil {
		return err
	}
	if old, err := readRequest(dir); err == nil {
		if sameRequest(r, old) {
			return nil
		}
		return failure("idempotency_conflict")
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if r.Managed != nil {
		store, err := authority(root, r)
		if err != nil {
			return err
		}
		defer store.Close()
		r, err = pinnedRequest(context.Background(), root, store, r)
		if err != nil {
			return err
		}
	}
	if r.ChannelID != "" && r.Harness == "" {
		return failure("channel_mismatch")
	}
	if strings.HasPrefix(r.Model, "-") {
		return failure("invalid_model")
	}
	switch r.upstream() {
	case "codex", "claude", "antigravity":
		if r.RoutineID != "" {
			return failure("unsupported_local_option")
		}
	case "grokbot":
		if !validID.MatchString(r.RoutineID) {
			return failure("routine_identity_required")
		}
		if r.Model != "" || r.Executable != "" {
			return failure("unsupported_routine_option")
		}
	default:
		return failure("unsupported_upstream")
	}
	if !filepath.IsAbs(worker) || !filepath.IsAbs(r.Workspace) || (r.Task == "") == (r.ChatID == "") || strings.TrimSpace(r.Prompt) == "" {
		return errors.New("absolute worker/workspace, one task or chat ID, and prompt required")
	}
	if r.Executable != "" && !filepath.IsAbs(r.Executable) {
		return errors.New("selected upstream executable must be absolute")
	}
	if fi, err := os.Stat(r.Workspace); err != nil || !fi.IsDir() {
		return errors.New("workspace unavailable")
	}
	if err = os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	data, err := json.Marshal(r)
	if err != nil {
		return err
	}
	path := filepath.Join(dir, "request.json")
	if err = publish(path, data); errors.Is(err, os.ErrExist) {
		previous, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if !bytes.Equal(previous, data) {
			return errors.New("run ID already bound to a different request")
		}
		return nil
	} else if err != nil {
		return err
	}
	cmd := exec.Command(worker, "host", root, r.Run)
	if err = StartDetached(cmd); err != nil {
		return fmt.Errorf("dispatch reserved, host launch unconfirmed: %w", err)
	}
	return nil
}
func readRequest(dir string) (Request, error) {
	var r Request
	b, err := os.ReadFile(filepath.Join(dir, "request.json"))
	if err == nil {
		err = json.Unmarshal(b, &r)
	}
	return r, err
}

func Host(root, run string) error { return host(root, run, triggerRoutine) }

func host(root, run string, trigger func(Request, func(string, string, string, int) error) error) (result error) {
	dir, err := directory(root, run)
	if err != nil {
		return err
	}
	r, err := readRequest(dir)
	if err != nil {
		return err
	}
	f, err := os.OpenFile(filepath.Join(dir, "events.jsonl"), os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
	if errors.Is(err, os.ErrExist) && r.Managed != nil && r.Managed.Intent {
		if snap, e := Observe(root, run, nil); e == nil && snap.State == "waiting_quota" {
			return nil
		}
	}
	if err != nil {
		return err
	}
	defer f.Close()
	journal := json.NewEncoder(f)
	emit := func(source, kind, id string, pid int) error {
		return journal.Encode(Event{Time: time.Now().UTC(), Source: source, Type: kind, ID: id, PID: pid})
	}
	defer func() {
		if result != nil {
			event := Event{Time: time.Now().UTC(), TimeBasis: "host_confirmed", Source: "host", Type: "failed", ID: "host_io_error"}
			var f *Failure
			if errors.As(result, &f) {
				event.ID = f.Code
			}
			var timed *timedFailure
			if errors.As(result, &timed) {
				event.Time, event.TimeBasis, event.SourceOffset = timed.At, timed.TimeBasis, timed.SourceOffset
			}
			_ = journal.Encode(event)
		}
	}()
	if err = emit("host", "started", "", os.Getpid()); err != nil {
		return err
	}
	stop, err := stopAt(dir)
	if err != nil {
		return err
	}
	if stop != nil {
		return emit("host", "stopped_before_launch", stop.Command, 0)
	}
	release, err := claimResume(root, r)
	if err != nil {
		return err
	}
	defer release()
	ctx := context.Background()
	store, err := authority(root, r)
	if err != nil {
		return err
	}
	if store != nil {
		defer store.Close()
	}
	if r.upstream() == "grokbot" {
		if store != nil {
			return failure("managed_hosted_admission_unsupported")
		}
		return trigger(r, emit)
	}
	if store != nil {
		frozen, err := pinnedRequest(ctx, root, store, r)
		if err != nil {
			return err
		}
		if !sameRequest(r, frozen) || r.ChannelRevision != frozen.ChannelRevision {
			return failure("channel_reverification_required")
		}
	}
	if store != nil && r.upstream() == "codex" {
		release, err := store.HoldCodexExecution(ctx)
		if err != nil {
			return failure("native_cli_gate_unavailable")
		}
		defer release()
	}
	if r.LocalSubscription {
		if _, err := exec.LookPath(r.Executable); err != nil {
			return failure("executable_unavailable")
		}
	} else if store != nil || r.ChannelRevision != 0 {
		if err := verifyInstallation(ctx, &r); err != nil {
			return err
		}
	}
	if r.ProviderRef != "" && r.provider.ID == "" && r.claudeKeySource == "" {
		return failure("channel_reverification_required")
	}
	program := r.Executable
	if program == "" {
		for _, a := range discovery.Scan(context.Background()) {
			if a.ID == r.upstream() && a.Status == "detected" {
				program = a.Path
				break
			}
		}
		if program == "" {
			return failure("executable_unavailable")
		}
	}
	var intent domain.DispatchIntent
	if r.Managed != nil && r.Managed.Intent {
		var err error
		intent, err = store.ExecutionIntent(ctx, r.Managed.Project, r.Run)
		if err != nil {
			return err
		}
		r.Prompt, err = projectdata.NativePrompt(ctx, store, intent)
		if err != nil {
			return err
		}
	}
	if r.ClaimBeforeWork && intent.MVPAssignment != nil {
		return runMVPAssignment(ctx, root, dir, program, r, intent, store, emit)
	}
	if intent.MVPAssignment != nil {
		template, err := json.Marshal(domain.MVPAssignmentOutput{Claim: *intent.MVPAssignment, Deliverable: "你实际完成的 Markdown 工作产物"})
		if err != nil {
			return err
		}
		r.Prompt += "\n\n以一个 JSON 对象返回真实领取确认和 Markdown 产物：\n" + string(template)
	}
	_, complete, err := runLocalTurn(ctx, root, dir, program, filepath.Join(dir, "final.txt"), "stderr", r, store, true, emit)
	if err != nil || !complete {
		return err
	}
	return publishLocalDelivery(dir, emit)
}

func runLocalTurn(ctx context.Context, root, dir, program, output, stderr string, r Request, store *domain.Store,
	first bool, emit func(string, string, string, int) error) (nativeStream, bool, error) {
	run := r.Run
	cmd, dutyMode := localCommand(r, program, output)
	diagnostics, err := os.OpenFile(filepath.Join(dir, stderr), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return nativeStream{}, false, err
	}
	defer diagnostics.Close()
	cmd.Stderr = diagnostics
	tree := newUpstreamTree(cmd)
	defer tree.close()
	pipe, err := tree.stdoutPipe()
	if err != nil {
		return nativeStream{}, false, err
	}
	defer pipe.Close()
	var turnStart time.Time
	start := func() error {
		turnStart = time.Now().UTC().Truncate(time.Millisecond)
		return tree.start()
	}
	if first {
		err = admitted(ctx, store, r, dutyMode, start)
	} else {
		owner, ownerErr := store.SessionOwner(ctx, r.Managed.Project, r.Managed.Session)
		if ownerErr != nil {
			return nativeStream{}, false, ownerErr
		}
		err = store.WithAutomaticInput(ctx, r.Managed.Project, r.Run, r.Managed.Session, owner.Epoch, start)
	}
	if err != nil {
		if tree.pid() != 0 {
			_ = tree.stop()
			return nativeStream{}, false, failure("launch_outcome_uncertain")
		}
		if errors.Is(err, domain.ErrStoppedBeforeLaunch) {
			stop := ProjectStopRequest(run)
			if err := Stop(root, stop); err != nil {
				return nativeStream{}, false, err
			}
			return nativeStream{}, false, emit("host", "stopped_before_launch", stop.Command, 0)
		}
		var problem *Failure
		if errors.As(err, &problem) {
			return nativeStream{}, false, err
		}
		return nativeStream{}, false, failure("upstream_launch_failed")
	}
	finishStop := watchStop(dir, tree.stop)
	defer finishStop()
	startup := "upstream_started"
	if !first {
		startup = "work_phase_started"
	}
	if err = emit("host", startup, "", tree.pid()); err != nil {
		return nativeStream{}, false, err
	}
	scanner := bufio.NewScanner(pipe)
	scanner.Buffer(make([]byte, 8192), 16<<20)
	stream := nativeStream{provider: r.upstream(), workspace: r.Workspace, requireText: r.LocalSubscription}
	source := r.upstream() + ".stream_json"
	if r.upstream() == "codex" {
		source = "codex.exec.json"
	}
	turnNumber := 0
	phase := "initial"
	if !first {
		phase = "work"
	}
	var claudeUsage *claudeRunUsage
	if r.upstream() == "claude" && store != nil && r.Managed != nil && r.Managed.Intent {
		claudeUsage = &claudeRunUsage{}
	}
	for scanner.Scan() {
		raw := scanner.Bytes()
		if r.upstream() == "claude" {
			// Undecodable telemetry frames cannot establish binding or
			// completion. Keep reading for valid native evidence.
			raw = bytes.TrimSpace(raw)
			if len(raw) == 0 || raw[0] != '{' || !json.Valid(raw) {
				continue
			}
			if windows, rateEvent := q.ClaudeStream(raw, stream.session); rateEvent {
				if len(windows) > 0 && claudeUsage != nil && r.ProviderRef == "" &&
					r.claudeKeySource == "none" && stream.keySource == r.claudeKeySource && strings.HasPrefix(r.ProviderScope, "claude:") {
					batch := domain.QuotaDisplayBatch(r.ChannelID, "stream-json", r.claudeAccountRef, "", time.Now(), windows)
					_ = PersistDisplayBatch(root, r.Run, stream.session, batch)
					_ = store.RecordExecutionDisplay(ctx, r.DisplayTarget(stream.session), batch)
				}
				if len(windows) > 0 {
					if err = emit(source, "rate_limit_event", "", 0); err != nil {
						return nativeStream{}, false, err
					}
				}
				continue
			}
		}
		turnEnded := stream.codexTurnEnded
		kind, id, err := stream.read(raw)
		if claudeUsage != nil {
			var resultFailure *timedFailure
			if errors.As(err, &resultFailure) {
				// A bound error result may still carry real token counts.
				kind = "result"
			}
			claudeUsage.observe(ctx, store, dir, phase, r, stream, raw, kind, turnStart)
		}
		if err != nil {
			if r.LocalSubscription && stream.session == "" {
				err = localStartupFailure(r, diagnostics.Name(), err)
			}
			return nativeStream{}, false, err
		}
		if id != "" && r.ResumeSession != "" && id != r.ResumeSession {
			return nativeStream{}, false, failure("resume_identity_mismatch")
		}
		if id != "" && first {
			if err = bindNative(ctx, store, r, id, tree.pid()); err != nil {
				return nativeStream{}, false, err
			}
		}
		if id != "" && kind != "thread.started" {
			if err = emit(r.upstream()+".binding", "session.bound", id, 0); err != nil {
				return nativeStream{}, false, err
			}
		}
		if kind == "turn.completed" && !turnEnded && r.upstream() == "codex" && r.Managed != nil && r.Managed.Intent {
			completed := time.Now().UTC()
			turnNumber++
			if usage := stream.codexUsage; usage != nil {
				usage.ReceiptID = fmt.Sprintf("%s-%d", phase, turnNumber)
				usage.StartedAt, usage.CompletedAt = turnStart, completed
				// Try the store immediately and keep a typed host receipt for
				// Sync to retry. Metering does not decide execution delivery.
				_ = persistCodexUsage(dir, stream.session, *usage)
				_ = store.RecordCodexTurnUsage(ctx, r.DisplayTarget(stream.session), *usage)
			}
			turnStart = completed
		}
		if err = emit(source, kind, id, 0); err != nil {
			return nativeStream{}, false, err
		}
	}
	if scanner.Err() != nil {
		return nativeStream{}, false, failure("native_stream_read_failed")
	}
	stoppedBy, waitErr := tree.wait(finishStop)
	if stoppedBy != "" && tree.confirmed() {
		return nativeStream{}, false, emit("host", "stopped", stoppedBy, tree.pid())
	}
	if stream.problem == "quota_denial" && r.Managed != nil && r.Managed.Intent && stream.session != "" && !r.LocalSubscription {
		snap, _ := Observe(root, r.Run, nil)
		observed, _ := ObserveQuota(ctx, snap)
		if observed.Status == "exhausted" && tree.quotaExitObserved() {
			return nativeStream{}, false, emit("host", "waiting_quota", "source_exit_observed", tree.pid())
		}
	}
	if stream.problem != "" {
		return nativeStream{}, false, failure(stream.problem)
	}
	if waitErr != nil {
		problem := error(failure("upstream_exit_failed"))
		if r.LocalSubscription && stream.session == "" {
			problem = localStartupFailure(r, diagnostics.Name(), problem)
		}
		return nativeStream{}, false, problem
	}
	if stream.session == "" || !stream.complete {
		return nativeStream{}, false, failure("native_completion_unverified")
	}
	if r.upstream() == "claude" && r.ChannelRevision > 0 && (stream.keySource != r.claudeKeySource || !stream.serviceTurn) {
		return nativeStream{}, false, failure("native_source_unknown")
	}
	if r.upstream() == "claude" && r.ChannelRevision > 0 && (stream.actualModel != r.Model || stream.actualModel == "" || r.ProviderRef != "" && (!stream.serviceOnActualModel || stream.answer == "" || stream.answer != stream.assistantText)) {
		return nativeStream{}, false, failure("channel_model_unverified")
	}
	if r.upstream() != "codex" {
		if err = publish(output, []byte(stream.answer)); err != nil {
			return nativeStream{}, false, err
		}
	}
	return stream, true, nil
}

func publishLocalDelivery(dir string, emit func(string, string, string, int) error) error {
	// Commit a single local inbox item. Reconciliation only reads it.
	if err := os.Link(filepath.Join(dir, "final.txt"), filepath.Join(dir, "delivery.txt")); err != nil {
		return err
	}
	return emit("host", "delivered", "", 0)
}

// Observe reads only complete journal records and never starts or delivers work.
// Pass the last successful observation time when reconnecting after an absence.
func Observe(root, run string, last *time.Time) (Snapshot, error) {
	s := Snapshot{ObservedAt: time.Now().UTC(), GapFrom: last, State: "launch_unconfirmed", Events: []Event{}}
	dir, err := directory(root, run)
	if err != nil {
		return s, err
	}
	s.Stop, err = stopAt(dir)
	if err != nil {
		return s, err
	}
	s.Request, err = readRequest(dir)
	if err != nil {
		return s, err
	}
	f, err := os.Open(filepath.Join(dir, "events.jsonl"))
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return s, err
	}
	defer f.Close()
	reader := bufio.NewReader(f)
	for {
		line, err := reader.ReadBytes('\n')
		if err == io.EOF {
			if len(line) > 0 {
				s.State = "unknown"
				s.FailureCode = "partial_journal"
				s.Failure = &Failure{s.FailureCode}
				return s, nil
			}
			break
		}
		if err != nil {
			return s, err
		}
		var e Event
		if err = json.Unmarshal(line, &e); err != nil {
			return s, err
		}
		s.Events = append(s.Events, e)
		harness := s.Request.upstream()
		codexBinding := harness == "codex" && e.Source == "codex.exec.json" && e.Type == "thread.started"
		localBinding := (harness == "antigravity" || harness == "claude") && e.Source == harness+".binding" && e.Type == "session.bound"
		switch {
		case codexBinding || localBinding:
			if e.ID == "" {
				s.FailureCode = "missing_native_session"
			} else if s.Session != "" && s.Session != e.ID {
				s.FailureCode = "session_mismatch"
			} else {
				s.Session = e.ID
			}
		case harness == "codex" && e.Source == "codex.exec.json" && e.Type == "turn.failed":
			s.FailureCode = "upstream_failed"
			if s.FailureEvent == nil {
				s.FailureEvent = &e
			}
		case harness == "codex" && e.Source == "codex.exec.json" && e.Type == "turn.completed" && s.Session == "":
			s.FailureCode = "missing_native_session"
		case e.Source == "host" && e.Type == "waiting_quota" && e.ID == "source_exit_observed":
			s.State = "waiting_quota"
		case e.Source == "host" && e.Type == "failed":
			if s.FailureEvent == nil || !e.Time.IsZero() && (s.FailureEvent.Time.IsZero() || s.FailureEvent.TimeBasis == "" && e.TimeBasis != "") {
				s.FailureEvent = &e
			}
			if s.FailureCode == "" {
				s.FailureCode = e.ID
				if s.FailureCode == "" {
					s.FailureCode = "host_failed"
				}
			}
		case e.Source == "host" && s.Stop != nil && s.Stop.Command == e.ID && (e.Type == "stopped_before_launch" || e.Type == "stopped"):
			s.State = e.Type
		case e.Source == "host" && (e.Type == "started" || e.Type == "upstream_started"):
			s.State = e.Type
		case harness == "grokbot" && e.Source == "grokbot.webhook" && e.ID == s.Request.RoutineID && (e.Type == "accepted" || e.Type == "acceptance_unknown"):
			s.State = e.Type
		}
	}
	if s.FailureCode != "" {
		s.State = "failed"
		s.Failure = &Failure{s.FailureCode}
		return s, nil
	}
	if s.Request.upstream() == "grokbot" {
		return s, nil
	}
	path := filepath.Join(dir, "delivery.txt")
	if info, statErr := os.Lstat(path); statErr == nil {
		if !info.Mode().IsRegular() {
			return s, errors.New("invalid delivery file")
		}
		s.Artifact = path
		s.State = "delivered"
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return s, statErr
	}
	return s, nil
}

// StartDetached launches an independently owned runtime worker.
func StartDetached(cmd *exec.Cmd) error {
	detach(cmd)
	if err := cmd.Start(); err != nil {
		return err
	}
	// Reap our child while the caller lives. The independent session outlives
	// the caller if it exits before this goroutine returns.
	go func() { _ = cmd.Wait() }()
	return nil
}
