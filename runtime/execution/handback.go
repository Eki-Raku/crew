package execution

import (
	"bufio"
	"context"
	"crew.local/runtime/domain"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// Handback reconciles a trusted domain handback intent against this runner's
// original binding. Retry the same evidence ID to replay the exact durable fact.
func Handback(ctx context.Context, root, run, command, event string, epoch int64) error {
	return reconcileHandback(ctx, root, run, command, event, epoch, false)
}

// ConsumeHandback retries only when the observed evidence changes.
func ConsumeHandback(ctx context.Context, root, run, command string, epoch int64) error {
	return reconcileHandback(ctx, root, run, command, "", epoch, true)
}

func reconcileHandback(ctx context.Context, root, run, command, event string, epoch int64, automatic bool) error {
	dir, err := directory(root, run)
	if err != nil {
		return err
	}
	if command == "" || (!automatic && !validID.MatchString(event)) || epoch < 1 {
		return failure("invalid_handback")
	}
	s, err := Observe(root, run, nil)
	if err != nil {
		return err
	}
	r := s.Request
	store, err := authority(root, r)
	if err != nil {
		return err
	}
	if store == nil {
		return failure("authority_required")
	}
	defer store.Close()
	replay := func(event string) (bool, error) {
		path := filepath.Join(dir, "handback-"+event+".json")
		var fact domain.Fact
		if saved, err := os.ReadFile(path); err == nil {
			if err = json.Unmarshal(saved, &fact); err != nil {
				return true, err
			}
			var bind struct {
				Request string `json:"request_id"`
				Epoch   int64  `json:"owner_epoch"`
			}
			if json.Unmarshal(fact.Data, &bind) != nil || bind.Request != command || bind.Epoch != epoch {
				return true, failure("idempotency_conflict")
			}
			return true, store.RecordHandback(ctx, fact)
		} else if !errors.Is(err, os.ErrNotExist) {
			return true, err
		}
		return false, nil
	}
	if !automatic {
		if found, err := replay(event); found {
			return err
		}
	}
	own, err := store.SessionOwner(ctx, r.Managed.Project, r.Managed.Session)
	if err != nil {
		return err
	}
	if own.ExecutionID != run || own.Epoch != epoch || own.Owner != "reconciling" || own.PendingRequestID != command {
		return failure("handback_binding_mismatch")
	}
	now := time.Now().UTC()
	evidence := []map[string]any{}
	var observations [][3]string
	record := func(kind, ref, version string) {
		observations = append(observations, [3]string{kind, ref, version})
		evidence = append(evidence, map[string]any{"id": event + "-" + kind, "source": map[string]string{"kind": kind, "ref": ref}, "artifact": map[string]string{"locator": ref, "version": version}, "outcome": "observed", "summary": "Runner checked bound " + kind + " evidence.", "checked_at": now})
	}
	artifacts, messages, workspace, task, decision := "unknown", "unknown", "unknown", "unknown", "unresolved"
	body, err := os.ReadFile(s.Artifact)
	if err == nil && s.State == "delivered" {
		artifacts = "verified"
		record("artifact", s.Artifact, fmt.Sprintf("%x", sha256.Sum256(body)))
	}
	if s.Session != "" && artifacts == "verified" && r.upstream() == "codex" {
		if hash, ok := codexHistory(s.Session, r.Workspace, string(body)); ok {
			messages = "verified"
			record("native", s.Session, hash)
		}
	}
	if entries, err := os.ReadDir(r.Workspace); err == nil && len(entries) == 0 {
		workspace = "verified"
		record("runner", r.Workspace, "empty-directory")
	} else {
		cmd := exec.CommandContext(ctx, "git", "-C", r.Workspace, "status", "--porcelain", "--untracked-files=all")
		if b, err := cmd.Output(); err == nil && len(b) == 0 {
			head, err := exec.CommandContext(ctx, "git", "-C", r.Workspace, "rev-parse", "HEAD").Output()
			if err == nil {
				workspace = "verified"
				record("runner", r.Workspace, strings.TrimSpace(string(head)))
			}
		}
	}
	if artifacts == "verified" && messages == "verified" && workspace == "verified" {
		task = "verified"
		decision = "already_done"
	}
	if automatic {
		identity, _ := json.Marshal([]any{command, run, epoch, decision, observations})
		event = fmt.Sprintf("handback-%x", sha256.Sum256(identity))
		if found, err := replay(event); found {
			return err
		}
		for i, item := range evidence {
			item["id"] = fmt.Sprintf("%s-%d", event, i)
		}
	}
	data, err := json.Marshal(map[string]any{"request_id": command, "execution_id": run, "session_id": r.Managed.Session, "owner_epoch": epoch, "messages": messages, "workspace": workspace, "artifacts": artifacts, "task": task, "decision": decision, "evidence": evidence, "summary": "Reconciled persisted execution, native history, workspace and delivered output."})
	if err != nil {
		return err
	}
	fact := domain.Fact{ProjectID: r.Managed.Project, EventID: event, SourceKind: "runner", SourceRef: r.RunnerID, OccurredAt: &now, Data: data}
	encoded, err := json.Marshal(fact)
	if err != nil {
		return err
	}
	if err = publish(filepath.Join(dir, "handback-"+event+".json"), encoded); errors.Is(err, os.ErrExist) {
		return Handback(ctx, root, run, command, event, epoch)
	} else if err != nil {
		return err
	}
	return store.RecordHandback(ctx, fact)
}

// Only open an exact bound session. Preserve a digest, never the transcript.
func codexHistory(session, workspace, answer string) (string, bool) {
	if !validID.MatchString(session) {
		return "", false
	}
	base := os.Getenv("CODEX_HOME")
	if base == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", false
		}
		base = filepath.Join(home, ".codex")
	}
	paths, err := filepath.Glob(filepath.Join(base, "sessions", "*", "*", "*", "rollout-*-"+session+".jsonl"))
	if err != nil || len(paths) != 1 {
		return "", false
	}
	f, err := os.Open(paths[0])
	if err != nil {
		return "", false
	}
	defer f.Close()
	before, err := f.Stat()
	if err != nil || !before.Mode().IsRegular() {
		return "", false
	}
	h := sha256.New()
	reader := bufio.NewReader(io.TeeReader(f, h))
	bound, complete := false, false
	for {
		line, err := reader.ReadBytes('\n')
		if err == io.EOF {
			if len(line) > 0 {
				return "", false
			}
			break
		}
		if err != nil {
			return "", false
		}
		var e struct {
			Type    string
			Payload struct {
				ID, Cwd, Type string
				Last          string `json:"last_agent_message"`
			}
		}
		if json.Unmarshal(line, &e) != nil {
			return "", false
		}
		if e.Type == "session_meta" {
			if e.Payload.ID != session || !sameWorkspace(e.Payload.Cwd, workspace) {
				return "", false
			}
			bound = true
		}
		if e.Type == "event_msg" {
			switch e.Payload.Type {
			case "task_started", "turn_aborted", "user_message":
				complete = false
			case "task_complete":
				complete = strings.TrimSpace(e.Payload.Last) == strings.TrimSpace(answer)
			}
		}
	}
	after, err := f.Stat()
	return fmt.Sprintf("%x", h.Sum(nil)), err == nil && before.Size() == after.Size() && bound && complete
}
