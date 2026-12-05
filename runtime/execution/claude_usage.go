package execution

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"crew.local/runtime/domain"
)

type claudeModelCounter struct {
	Provider   string
	Input      *int64 `json:"inputTokens"`
	CacheRead  *int64 `json:"cacheReadInputTokens"`
	CacheWrite *int64 `json:"cacheCreationInputTokens"`
	Output     *int64 `json:"outputTokens"`
}

func claudeModelCounters(raw json.RawMessage) map[string]claudeModelCounter {
	var models map[string]json.RawMessage
	_ = json.Unmarshal(raw, &models)
	out := make(map[string]claudeModelCounter, len(models))
	for name, raw := range models {
		var count claudeModelCounter
		if json.Unmarshal(raw, &count) == nil {
			out[name] = count
		}
	}
	return out
}

func claudeResultModels(e nativeEvent, actual string) []domain.ClaudeModelUsage {
	counts := claudeModelCounters(e.ModelUsage)
	var out []domain.ClaudeModelUsage
	for name, count := range counts {
		m := domain.ClaudeModelUsage{
			Model: safeClaudeMeterModel(name), Input: count.Input, Output: count.Output,
			CacheRead: count.CacheRead, CacheWrite: count.CacheWrite,
		}
		if m.HasUsage() && m.Model != "" {
			out = append(out, m)
		}
	}
	if len(out) != 0 {
		slices.SortFunc(out, func(a, b domain.ClaudeModelUsage) int { return strings.Compare(a.Model, b.Model) })
		return out
	}
	// result.usage is the aggregate, so it is only a fallback for modelUsage.
	var all domain.ClaudeModelUsage
	if json.Unmarshal(e.Usage, &all) != nil || !all.HasUsage() {
		return nil
	}
	all.Model = safeClaudeMeterModel(actual)
	if len(counts) > 1 {
		all.Model = ""
	}
	return []domain.ClaudeModelUsage{all}
}

func safeClaudeMeterModel(model string) string {
	lower := strings.ToLower(model)
	if !claudeModelID.MatchString(model) || strings.HasPrefix(lower, "sk-") ||
		strings.HasPrefix(lower, "sk_") || strings.HasPrefix(lower, "eyj") {
		return ""
	}
	return model
}

type claudeUsageReceipt struct {
	NativeSessionID string                 `json:"native_session_id"`
	Turn            domain.ClaudeTurnUsage `json:"turn"`
}

// claudeRunUsage is owned by runLocalTurn. Discovery and verification probes
// use the native adapter but never create this collector or its receipts.
type claudeRunUsage struct {
	keys    []string
	written bool
}

func (u *claudeRunUsage) observe(ctx context.Context, store *domain.Store, dir, phase string, r Request,
	stream nativeStream, raw []byte, kind string, started time.Time) {
	if u.written || stream.session == "" || stream.keySource != r.claudeKeySource ||
		(kind != "assistant" && kind != "result") {
		return
	}
	var identity struct {
		Session      string          `json:"session_id"`
		Parent       *string         `json:"parent_tool_use_id"`
		RequestID    json.RawMessage `json:"request_id"`
		RequestCamel json.RawMessage `json:"requestId"`
		Message      json.RawMessage
	}
	if json.Unmarshal(raw, &identity) != nil || identity.Session != stream.session {
		return
	}
	var request string
	if json.Unmarshal(identity.RequestCamel, &request) != nil || request == "" {
		_ = json.Unmarshal(identity.RequestID, &request)
	}
	var message struct{ ID string }
	_ = json.Unmarshal(identity.Message, &message)
	u.keys = append(u.keys, domain.ClaudeUsageKeys(r.ChannelID, stream.session,
		strings.TrimSpace(message.ID), strings.TrimSpace(request))...)
	if kind != "result" || identity.Parent != nil {
		return
	}

	var e nativeEvent
	if json.Unmarshal(raw, &e) != nil || e.IsError == nil || e.Subtype == "" {
		return
	}
	models := claudeResultModels(e, stream.actualModel)
	if len(models) == 0 {
		return
	}
	u.written = true
	slices.Sort(u.keys)
	turn := domain.ClaudeTurnUsage{StartedAt: started, CompletedAt: time.Now().UTC(),
		Keys: slices.Compact(u.keys), Models: models}
	// Write through for live observers and keep a typed receipt for retry.
	if receipt, err := json.Marshal(claudeUsageReceipt{NativeSessionID: stream.session, Turn: turn}); err == nil {
		_ = publish(filepath.Join(dir, "claude-usage-"+phase+".json"), receipt)
	}
	_ = store.RecordClaudeTurnUsage(ctx, r.DisplayTarget(stream.session), turn)
}

// VisitClaudeUsage replays immutable receipts produced by the business worker.
func VisitClaudeUsage(root, run string, visit func(string, domain.ClaudeTurnUsage) error) error {
	dir, err := directory(root, run)
	if err != nil {
		return err
	}
	var issues []error
	for _, phase := range []string{"initial", "work"} {
		raw, err := os.ReadFile(filepath.Join(dir, "claude-usage-"+phase+".json"))
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			issues = append(issues, err)
			continue
		}
		var receipt claudeUsageReceipt
		if json.Unmarshal(raw, &receipt) != nil {
			issues = append(issues, errors.New("invalid Claude usage receipt"))
			continue
		}
		issues = append(issues, visit(receipt.NativeSessionID, receipt.Turn))
	}
	return errors.Join(issues...)
}
