package execution

import (
	"context"
	"crew.local/runtime/delivery"
	"crew.local/runtime/domain"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"time"
)

func ApplyBinding(r Request, b domain.ChannelBinding) (Request, error) {
	if b.LocalSubscription {
		if (b.AppID != "codex" && b.AppID != "antigravity") || b.AppID != r.upstream() ||
			r.ChannelID != b.ChannelID || b.Kind != "subscription" || !filepath.IsAbs(b.ExecutablePath) ||
			b.ProviderScope != "os-profile:"+b.AppID+"-default" {
			return r, failure("channel_mismatch")
		}
		r.LocalSubscription = true
		r.Executable = b.ExecutablePath
		r.ProviderScope = b.ProviderScope
		r.ProviderRef = ""
		return r, nil
	}
	named := selectedProvider(b.AppID, b.Kind, b.CredentialRef) || claudeProfile(b.AppID, b.Kind, b.CredentialRef)
	if b.Revision < 1 || b.AppID != r.upstream() || r.ChannelID != b.ChannelID || (!named && b.Kind != "subscription") || !filepath.IsAbs(b.ExecutablePath) || len(b.Fingerprint) != 64 || b.ExecutableVersion == "" || b.ProviderScope == "" {
		return r, failure("channel_reverification_required")
	}
	if r.Model != "" && !slices.Contains(b.Models, r.Model) {
		return r, failure("channel_model_unverified")
	}
	if named {
		r.ProviderRef = b.CredentialRef
	} else {
		r.ProviderRef = ""
	}
	r.ChannelRevision = b.Revision
	r.QuotaGroupID = b.QuotaGroupID
	r.Executable = b.ExecutablePath
	r.ExecutableVersion = b.ExecutableVersion
	r.Fingerprint = b.Fingerprint
	r.ProviderScope = b.ProviderScope
	return r, nil
}
func pinnedRequest(ctx context.Context, root string, s *domain.Store, r Request) (Request, error) {
	var binding domain.ChannelBinding
	if r.Managed.Intent {
		intent, err := s.ExecutionIntent(ctx, r.Managed.Project, r.Run)
		if err != nil {
			return r, err
		}
		if intent.Harness != r.Harness || intent.Model != r.Model || intent.Effort != r.Effort || intent.EmployeeID != r.Managed.Employee || intent.ChannelID != r.ChannelID || intent.WorkspaceRoot != r.Workspace || intent.Instructions != r.Prompt || intent.DutyPrompt != r.DutyPrompt {
			return r, failure("intent_binding_conflict")
		}
		binding = intent.Binding
		var t struct {
			Workspace struct {
				Branch *string
				Target *string `json:"target_branch"`
			}
			Objective struct {
				ID       string
				Revision int
			}
		}
		if err = json.Unmarshal(intent.Task, &t); err != nil {
			return r, err
		}
		r.WorktreeWrite = false
		if t.Workspace.Branch != nil && intent.StepKind == "work" {
			b, err := os.ReadFile(filepath.Join(root, ".machine"))
			if err != nil {
				return r, err
			}
			plans := filepath.Join(string(b), "crew-v1", "project-deliveries", fmt.Sprintf("%x", sha256.Sum256([]byte(intent.ProjectID))))
			p, err := delivery.Worktree(plans, r.Run)
			if err != nil || t.Workspace.Target == nil || p.Project != intent.ProjectID || p.Run != intent.ExecutionID || p.Task != intent.TaskID || p.Workspace != intent.WorkspaceRoot || p.Developer != intent.EmployeeID || p.DeveloperChannel != intent.ChannelID || p.Branch != *t.Workspace.Branch || p.Target != *t.Workspace.Target || p.Objective != fmt.Sprintf("%s@%d", t.Objective.ID, t.Objective.Revision) {
				return r, failure("development_worktree_unverified")
			}
			if r.upstream() != "codex" {
				return r, failure("development_harness_unsupported")
			}
			r.WorktreeWrite = true
		}
	} else {
		var err error
		binding, err = s.ChannelBinding(ctx, r.ChannelID)
		if err != nil {
			return r, failure("channel_reverification_required")
		}
	}
	return ApplyBinding(r, binding)
}
func verifyInstallation(ctx context.Context, r *Request) error {
	if r.ChannelRevision < 1 || r.Fingerprint == "" || !filepath.IsAbs(r.Executable) {
		return failure("channel_reverification_required")
	}
	// Verify the selected bytes before invoking even --version on that program.
	f, err := os.Open(r.Executable)
	if err != nil {
		return failure("channel_reverification_required")
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		return failure("channel_reverification_required")
	}
	h := sha256.New()
	if _, err = io.Copy(h, f); err != nil || fmt.Sprintf("%x", h.Sum(nil)) != r.Fingerprint {
		return failure("channel_reverification_required")
	}
	proof, err := installation(ctx, r.Harness, r.Executable, r.ProviderScope)
	if err == nil && r.Harness == "codex" && r.ProviderRef != "" {
		providerCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
		defer cancel()
		p, e := readProvider(providerCtx, r.Executable, r.ProviderRef)
		if e != nil {
			return e
		}
		proof.ProviderScope = p.scope(proof.ProviderScope)
		r.provider = p
	}
	if err == nil && r.Harness == "claude" {
		kind := "subscription"
		if r.ProviderRef != "" {
			kind = strings.TrimPrefix(r.ProviderRef, "claude-profile:")
		}
		d, e := discoverClaude(ctx, Channel{ID: r.ChannelID, AppID: "claude", Kind: kind, CredentialRef: r.ProviderRef, Executable: r.Executable}, "", r.Workspace)
		if e != nil {
			return e
		}
		r.claudeKeySource = d.keySource
		r.claudeAccountRef = d.accountRef
		proof.ProviderScope = d.route
	}
	if err != nil || proof.Fingerprint != r.Fingerprint || proof.Version != r.ExecutableVersion || proof.ProviderScope != r.ProviderScope {
		return failure("channel_reverification_required")
	}
	return nil
}

// Input replay ignores only machine-resolved fields omitted by the original caller.
func sameRequest(submitted, stored Request) bool {
	if submitted.Managed != nil {
		if submitted.ProviderRef == "" {
			submitted.ProviderRef = stored.ProviderRef
		}
		if submitted.QuotaGroupID == "" {
			submitted.QuotaGroupID = stored.QuotaGroupID
		}
		if submitted.Executable == "" {
			submitted.Executable = stored.Executable
		}
		if submitted.ExecutableVersion == "" {
			submitted.ExecutableVersion = stored.ExecutableVersion
		}
		if submitted.Fingerprint == "" {
			submitted.Fingerprint = stored.Fingerprint
		}
		if submitted.ChannelRevision == 0 {
			submitted.ChannelRevision = stored.ChannelRevision
		}
		if submitted.ProviderScope == "" {
			submitted.ProviderScope = stored.ProviderScope
		}
	}
	return reflect.DeepEqual(submitted, stored)
}

// CheckClaudeResumeRoute reads local CLI profile and installation evidence to
// compare with the historical request. It sends no model prompt.
func CheckClaudeResumeRoute(ctx context.Context, r Request) error {
	if r.Harness != "claude" {
		return failure("resume_unsupported")
	}
	return verifyInstallation(ctx, &r)
}
