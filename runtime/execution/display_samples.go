package execution

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"crew.local/runtime/domain"
)

type displayReceipt struct {
	NativeSessionID string                    `json:"native_session_id"`
	Batch           domain.DisplaySampleBatch `json:"batch"`
}

func (r Request) DisplayTarget(nativeSession string) domain.ExecutionDisplayTarget {
	return domain.ExecutionDisplayTarget{
		ProjectID: r.Managed.Project, ChannelID: r.ChannelID, ExecutionID: r.Run,
		RunnerID: r.RunnerID, NativeSessionID: nativeSession,
		Route: domain.DisplaySampleRoute{AppID: r.upstream(), ExecutablePath: r.Executable,
			ProviderScope: r.ProviderScope, Fingerprint: r.Fingerprint, BindingRevision: r.ChannelRevision},
	}
}

// PersistDisplayBatch journals a parsed native receipt alongside the host
// journal so Sync can recover it even when the desktop is closed.
func PersistDisplayBatch(root, run, nativeSession string, batch domain.DisplaySampleBatch) error {
	dir, err := directory(root, run)
	if err != nil {
		return err
	}
	r, err := readRequest(dir)
	if err != nil {
		return err
	}
	if r.Managed == nil || !r.Managed.Intent || r.Run != run || nativeSession == "" {
		return errors.New("display receipt requires a managed execution and native session")
	}
	if err := domain.ValidateExecutionDisplayBatch(r.DisplayTarget(nativeSession), batch, r.QuotaGroupID); err != nil {
		return err
	}
	data, err := json.Marshal(displayReceipt{NativeSessionID: nativeSession, Batch: batch})
	if err != nil {
		return err
	}
	parent := filepath.Join(dir, "display-receipts")
	if err := os.MkdirAll(parent, 0700); err != nil {
		return err
	}
	identity, _ := json.Marshal([]string{batch.Source, batch.ID})
	path := filepath.Join(parent, fmt.Sprintf("%x.json", sha256.Sum256(identity)))
	err = publish(path, data)
	if !errors.Is(err, os.ErrExist) {
		return err
	}
	prior, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if !bytes.Equal(prior, data) {
		return errors.New("display receipt identity already has different content")
	}
	return nil
}

// VisitDisplayBatches reads only fully published host receipts.
func VisitDisplayBatches(root, run string, visit func(string, domain.DisplaySampleBatch) error) error {
	dir, err := directory(root, run)
	if err != nil {
		return err
	}
	parent := filepath.Join(dir, "display-receipts")
	entries, err := os.ReadDir(parent)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var issues []error
	for _, entry := range entries {
		if !entry.Type().IsRegular() || filepath.Ext(entry.Name()) != ".json" {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(parent, entry.Name()))
		if err != nil {
			issues = append(issues, err)
			continue
		}
		var receipt displayReceipt
		if err := json.Unmarshal(raw, &receipt); err != nil {
			issues = append(issues, err)
			continue
		}
		if err := visit(receipt.NativeSessionID, receipt.Batch); err != nil {
			issues = append(issues, err)
		}
	}
	return errors.Join(issues...)
}
