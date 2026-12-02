package execution

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// claimResume restricts a new turn to a successfully delivered session in this
// conversation, workspace and native profile. A crashed host leaves an explicit
// outstanding claim for reconciliation instead of risking concurrent input.
func claimResume(root string, r Request) (func(), error) {
	if r.ResumeSession == "" {
		return func() {}, nil
	}
	if r.upstream() != "codex" && r.upstream() != "antigravity" && r.upstream() != "claude" {
		return nil, failure("resume_unsupported")
	}
	if !validID.MatchString(r.ResumeSession) {
		return nil, failure("invalid_native_session")
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil, err
	}
	found := false
	for _, entry := range entries {
		if !entry.IsDir() || !validID.MatchString(entry.Name()) || entry.Name() == r.Run {
			continue
		}
		previous, err := readRequest(filepath.Join(root, entry.Name()))
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if (r.Managed == nil) != (previous.Managed == nil) {
			continue
		}
		if r.Managed != nil && (previous.Run != r.Managed.Previous || previous.Managed.Employee != r.Managed.Employee || previous.Managed.Session != r.Managed.Session || previous.Managed.Project != r.Managed.Project) {
			continue
		}
		if previous.ChatID != r.ChatID || previous.Task != r.Task || previous.upstream() != r.upstream() || previous.ChannelID != r.ChannelID || previous.RunnerID != r.RunnerID || previous.ProviderScope != r.ProviderScope || previous.ProviderRef != r.ProviderRef || previous.Model != r.Model || previous.DutyPrompt != r.DutyPrompt || previous.Executable != r.Executable || previous.ChannelRevision != r.ChannelRevision || previous.Fingerprint != r.Fingerprint || previous.ExecutableVersion != r.ExecutableVersion || !sameWorkspace(previous.Workspace, r.Workspace) {
			continue
		}
		s, err := Observe(root, previous.Run, nil)
		if err != nil {
			return nil, err
		}
		if s.Session == r.ResumeSession && s.State == "delivered" {
			found = true
			break
		}
	}
	if !found {
		return nil, failure("resume_binding_unverified")
	}
	key := sha256.Sum256([]byte(r.upstream() + "\x00" + r.ResumeSession))
	claim := filepath.Join(root, fmt.Sprintf(".resume-%x", key))
	if err = publish(claim, []byte(r.Run)); errors.Is(err, os.ErrExist) {
		return nil, failure("native_session_busy")
	} else if err != nil {
		return nil, err
	}
	return func() { _ = os.Remove(claim) }, nil
}
