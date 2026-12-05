package execution

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"

	"crew.local/runtime/domain"
)

type codexUsageReceipt struct {
	NativeSessionID string                `json:"native_session_id"`
	Turn            domain.CodexTurnUsage `json:"turn"`
}

func parseCodexUsage(raw json.RawMessage) *domain.CodexTurnUsage {
	var parsed struct {
		domain.CodexTurnUsage
		Reasoning *int64 `json:"reasoning_tokens"`
	}
	if json.Unmarshal(raw, &parsed) != nil {
		return nil
	}
	// The typed journal gets numbers only. Host metadata comes from the
	// execution boundary, independently of fields in the native frame.
	usage := domain.CodexTurnUsage{
		InputTokens: parsed.InputTokens, CachedInput: parsed.CachedInput, OutputTokens: parsed.OutputTokens,
		ReasoningTokens: parsed.ReasoningTokens, TotalTokens: parsed.TotalTokens,
	}
	if usage.ReasoningTokens == nil {
		usage.ReasoningTokens = parsed.Reasoning
	}
	if !usage.HasUsage() {
		return nil
	}
	return &usage
}

func persistCodexUsage(dir, native string, turn domain.CodexTurnUsage) error {
	raw, err := json.Marshal(codexUsageReceipt{NativeSessionID: native, Turn: turn})
	if err != nil {
		return err
	}
	path := filepath.Join(dir, "codex-usage-"+turn.ReceiptID+".json")
	err = publish(path, raw)
	if !errors.Is(err, os.ErrExist) {
		return err
	}
	old, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if !bytes.Equal(old, raw) {
		return errors.New("Codex usage receipt identity already has different content")
	}
	return nil
}

// VisitCodexUsage reads completed, typed receipts published by the host.
func VisitCodexUsage(root, run string, visit func(string, domain.CodexTurnUsage) error) error {
	dir, err := directory(root, run)
	if err != nil {
		return err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	var issues []error
	for _, entry := range entries {
		if !entry.Type().IsRegular() || !strings.HasPrefix(entry.Name(), "codex-usage-") || filepath.Ext(entry.Name()) != ".json" {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(dir, entry.Name()))
		if err != nil {
			issues = append(issues, err)
			continue
		}
		var receipt codexUsageReceipt
		if json.Unmarshal(raw, &receipt) != nil || entry.Name() != "codex-usage-"+receipt.Turn.ReceiptID+".json" {
			issues = append(issues, errors.New("invalid Codex usage receipt"))
			continue
		}
		issues = append(issues, visit(receipt.NativeSessionID, receipt.Turn))
	}
	return errors.Join(issues...)
}
