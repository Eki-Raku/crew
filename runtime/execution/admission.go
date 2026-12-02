package execution

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strconv"

	"crew.local/runtime/domain"
)

// ManagedRun identifies authority records. Session identifies the logical domain
// session; ResumeSession carries the separately checked upstream's native ID.
type ManagedRun struct {
	Intent   bool   `json:"execution_intent,omitempty"`
	Project  string `json:"project_id"`
	Employee string `json:"employee_id"`
	Session  string `json:"session_id"`
	Previous string `json:"previous_execution_id,omitempty"`
	Epoch    int64  `json:"owner_epoch,omitempty"`
}

// AttachControl permanently binds this private run root to the existing machine store.
func AttachControl(root, machine string) error {
	if !filepath.IsAbs(root) || !filepath.IsAbs(machine) {
		return errors.New("absolute control paths required")
	}
	real, err := filepath.EvalSymlinks(machine)
	if err != nil {
		return err
	}
	if _, err = os.Stat(filepath.Join(real, "crew-v1", "control.sqlite3")); err != nil {
		return err
	}
	if err = os.MkdirAll(root, 0700); err != nil {
		return err
	}
	path := filepath.Join(root, ".machine")
	err = publish(path, []byte(real))
	if errors.Is(err, os.ErrExist) {
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if string(b) != real {
			return failure("authority_conflict")
		}
		return nil
	}
	return err
}
func authority(root string, r Request) (*domain.Store, error) {
	b, err := os.ReadFile(filepath.Join(root, ".machine"))
	if errors.Is(err, os.ErrNotExist) && r.Managed == nil {
		return nil, nil
	}
	if err != nil {
		return nil, failure("authority_unavailable")
	}
	m := r.Managed
	if m == nil || m.Employee == "" || m.Session == "" || r.ChannelID == "" || r.RunnerID == "" {
		return nil, failure("employee_binding_required")
	}
	if r.ResumeSession != "" && (m.Previous == "" || m.Epoch < 1) {
		return nil, failure("owner_epoch_required")
	}
	return domain.Open(string(b))
}
func bindNative(ctx context.Context, store *domain.Store, r Request, native string, pid int) error {
	if store == nil {
		return nil
	}
	m := r.Managed
	err := store.BindSession(ctx, domain.SessionBinding{ProjectID: m.Project, ExecutionID: r.Run, PreviousExecutionID: m.Previous, EmployeeID: m.Employee, SessionID: m.Session, RunnerID: r.RunnerID, Harness: r.upstream(), ProviderScope: r.ProviderScope, NativeID: native, UpstreamRef: "pid:" + strconv.Itoa(pid)})
	if err != nil {
		return failure("native_domain_binding_unconfirmed")
	}
	return nil
}

type continuationGate interface {
	WithContinuationAdmission(context.Context, string, string, string, string, string, int64, func() error) error
}

func admitted(ctx context.Context, store *domain.Store, r Request, mode domain.DutyPromptMode, start func() error) error {
	if store == nil {
		return start()
	}
	m := r.Managed
	var err error
	if m.Intent {
		claim, claimErr := store.ClaimExecutionWithDutyMode(ctx, m.Project, r.Run, r.RunnerID, mode)
		if errors.Is(claimErr, domain.ErrStoppedBeforeLaunch) {
			return claimErr
		}
		if claimErr != nil {
			return failure("claim_denied")
		}
		if !claim.Fresh {
			return failure("claim_not_fresh")
		}
		return store.WithExecutionAdmission(ctx, m.Project, r.Run, r.RunnerID, start)
	}
	if r.ResumeSession != "" {
		gate, ok := any(store).(continuationGate)
		if !ok {
			return failure("continuation_admission_unavailable")
		}
		err = gate.WithContinuationAdmission(ctx, m.Project, m.Employee, r.ChannelID, m.Previous, m.Session, m.Epoch, start)
	} else {
		err = store.WithDispatchAdmission(ctx, m.Project, m.Employee, r.ChannelID, start)
	}
	if err != nil {
		return failure("dispatch_or_input_denied")
	}
	return nil
}
