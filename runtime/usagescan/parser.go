package usagescan

import (
	"bytes"
	"encoding/json"
	"regexp"
	"strconv"
	"strings"
	"time"

	q "crew.local/runtime/internal/quotareading"
)

const scannerVersion = 2 // All local sessions, including those without Crew bindings.

type parserState struct {
	Version      int         `json:"version,omitempty"`
	Attribution  string      `json:"attribution,omitempty"`
	DiscardLine  bool        `json:"discard_line,omitempty"`
	QuotaVersion int         `json:"quota_version,omitempty"`
	Codex        *codexState `json:"codex,omitempty"`
}

func attributionKey(target Target) string {
	if target.ProjectID == "" {
		return ""
	}
	return digest([]byte(target.ProjectID + "\x00" + target.ChannelID))
}

func (s *parserState) parse(session Session, line []byte, now time.Time) *Record {
	switch session.Provider {
	case Claude:
		return claudeRecord(session.NativeID, line, now)
	case Antigravity:
		return antigravityRecord(line, now)
	case Codex:
		if s.Codex == nil {
			s.Codex = new(codexState)
		}
		return s.Codex.parse(session.NativeID, line, now, nil)
	}
	return nil
}

func (s *parserState) gap() {
	if s.Codex != nil {
		s.Codex.Total = nil
		s.Codex.SeenCounter = true
	}
}

func (r *Record) date(stamp string, now time.Time) {
	if t, ok := logTime(stamp, now); ok {
		r.OccurredAt = &t
		if strings.HasSuffix(stamp, "-00:00") {
			r.SourceOffset = "-00:00"
		}
	}
}

var logClock = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$`)

func logTime(stamp string, now time.Time) (time.Time, bool) {
	if !logClock.MatchString(stamp) {
		return time.Time{}, false
	}
	t, err := time.Parse(time.RFC3339Nano, stamp)
	return t, err == nil && !t.IsZero() && t.UTC().Year() >= 0 && t.UTC().Year() <= 9999 && !t.After(now)
}

func (r *Record) hasCounts() bool {
	for _, count := range []*int64{r.Input, r.CacheRead, r.CacheWrite, r.Output, r.Total} {
		if count != nil && (*count < 0 || *count > 9007199254740991) {
			return false
		}
	}
	return r.Input != nil || r.CacheRead != nil || r.CacheWrite != nil || r.Output != nil || r.Total != nil
}

func claudeRecord(native string, line []byte, now time.Time) *Record {
	var entry struct {
		Type, Timestamp string
		SessionID       string          `json:"sessionId"`
		RequestID       json.RawMessage `json:"requestId"`
		Message         struct {
			ID, Model, Role string
			Usage           *struct {
				Input  *int64 `json:"input_tokens"`
				Output *int64 `json:"output_tokens"`
				Read   *int64 `json:"cache_read_input_tokens"`
				Write  *int64 `json:"cache_creation_input_tokens"`
			}
		}
	}
	if json.Unmarshal(line, &entry) != nil || entry.Type != "assistant" ||
		entry.SessionID != "" && entry.SessionID != native || entry.Message.Role != "" && entry.Message.Role != "assistant" ||
		strings.TrimSpace(entry.Message.ID) == "" || entry.Message.Usage == nil {
		return nil
	}
	// Native message IDs identify the same response across content frames.
	// requestId is optional and may be absent on some of those frames.
	var requestID string
	_ = json.Unmarshal(entry.RequestID, &requestID)
	u := entry.Message.Usage
	r := &Record{ReceiptID: entry.Message.ID, Model: entry.Message.Model, Source: "claude-project-log", ClaudeRequestID: strings.TrimSpace(requestID),
		Input: u.Input, Output: u.Output, CacheRead: u.Read, CacheWrite: u.Write}
	r.date(entry.Timestamp, now)
	if !r.hasCounts() {
		return nil
	}
	return r
}

type antigravityStep struct {
	Type       string `json:"type"`
	StepType   string `json:"step_type"`
	Status     string `json:"status"`
	StepStatus string `json:"step_status"`
	Index      *int64 `json:"step_index"`
	CreatedAt  string `json:"created_at"`
	Model      string `json:"model"`
	Input      *int64 `json:"input_tokens"`
	Output     *int64 `json:"output_tokens"`
	CacheRead  *int64 `json:"cache_read_tokens"`
	CacheWrite *int64 `json:"cache_write_tokens"`
}

func antigravityRecord(line []byte, now time.Time) *Record {
	var step antigravityStep
	if json.Unmarshal(line, &step) != nil || step.Index == nil || *step.Index < 0 {
		return nil
	}
	kind, status := step.StepType, step.StepStatus
	if kind == "" {
		kind = step.Type
	}
	if status == "" {
		status = step.Status
	}
	if strings.TrimPrefix(kind, "CORTEX_STEP_TYPE_") != "PLANNER_RESPONSE" ||
		strings.TrimPrefix(status, "CORTEX_STEP_STATUS_") != "DONE" {
		return nil
	}
	r := &Record{ReceiptID: strconv.FormatInt(*step.Index, 10), Source: "antigravity-transcript",
		Model: step.Model, Input: step.Input, Output: step.Output, CacheRead: step.CacheRead, CacheWrite: step.CacheWrite}
	if strings.Contains(strings.ToLower(r.Model), "orchestrator") {
		r.Model = ""
	}
	r.date(step.CreatedAt, now)
	if !r.hasCounts() {
		return nil
	}
	return r
}

type codexCounters struct {
	Input       *int64 `json:"input_tokens"`
	CachedInput *int64 `json:"cached_input_tokens"`
	Output      *int64 `json:"output_tokens"`
	Reasoning   *int64 `json:"reasoning_output_tokens"`
	Total       *int64 `json:"total_tokens"`
}

func (c *codexCounters) counts() []*int64 {
	return []*int64{c.Input, c.CachedInput, c.Output, c.Reasoning, c.Total}
}

func (c *codexCounters) valid() *codexCounters {
	if c == nil {
		return nil
	}
	present := false
	for _, n := range c.counts() {
		if n != nil {
			if *n < 0 || *n > 9007199254740991 {
				return nil
			}
			present = true
		}
	}
	if !present || c.Input != nil && c.CachedInput != nil && *c.CachedInput > *c.Input {
		return nil
	}
	return c
}

const codexQuotaVersion = 1

var codexAccountID = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$`)
var codexModel = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$`)

type codexEvent struct {
	Type, Timestamp string
	Payload         struct {
		Type, ID, Timestamp, Model string
		ForkedFrom                 json.RawMessage `json:"forked_from_id"`
		SpawnedFrom                json.RawMessage `json:"spawned_from"`
		SourceRaw                  json.RawMessage `json:"source"`
		Rate                       json.RawMessage `json:"rate_limits"`
		AccountID                  json.RawMessage `json:"account_id"`
		ModelProvider              string          `json:"model_provider"`
		Info                       *struct {
			Total *codexCounters `json:"total_token_usage"`
			Last  *codexCounters `json:"last_token_usage"`
		}
	}
}

func nonNullJSON(raw json.RawMessage) bool {
	raw = bytes.TrimSpace(raw)
	return len(raw) > 0 && string(raw) != "null" && string(raw) != `""` && string(raw) != "false"
}

func (e *codexEvent) hasParent() bool {
	p := &e.Payload
	// Codex also records spawned parents under the subagent source variant.
	var source struct {
		Subagent struct {
			ThreadSpawn json.RawMessage `json:"thread_spawn"`
		} `json:"subagent"`
	}
	_ = json.Unmarshal(p.SourceRaw, &source)
	return nonNullJSON(p.ForkedFrom) || nonNullJSON(p.SpawnedFrom) || nonNullJSON(source.Subagent.ThreadSpawn)
}

type codexState struct {
	Bound       bool           `json:"bound"`
	Invalid     bool           `json:"invalid,omitempty"`
	HasParent   bool           `json:"has_parent,omitempty"`
	Started     *time.Time     `json:"started,omitempty"`
	Model       string         `json:"model,omitempty"`
	Total       *codexCounters `json:"total,omitempty"`
	SeenCounter bool           `json:"seen_counter,omitempty"`
	ChildTurn   bool           `json:"child_turn,omitempty"`
	AccountRef  string         `json:"account_ref,omitempty"`
	ProviderRef string         `json:"provider_ref,omitempty"`
}

func (s *codexState) parse(native string, line []byte, now time.Time, quota map[[3]string]q.TimedWindow) *Record {
	var e codexEvent
	if json.Unmarshal(line, &e) != nil {
		s.Total = nil
		s.SeenCounter = true
		return nil
	}
	p := &e.Payload
	if e.Type == "session_meta" {
		if s.Bound || p.ID != native {
			s.Invalid = true
			return nil
		}
		s.Bound = true
		s.AccountRef = rolloutAccount(p.AccountID)
		if p.ModelProvider != "" {
			s.ProviderRef = digest([]byte(p.ModelProvider))
		}
		s.HasParent = e.hasParent()
		if s.HasParent {
			// The rollout envelope records creation of this log. Use the
			// session timestamp only when the envelope does not report one.
			stamp := e.Timestamp
			if stamp == "" {
				stamp = p.Timestamp
			}
			if started, valid := logTime(stamp, now); valid {
				s.Started = &started
			}
		}
	}
	if !s.Bound || s.Invalid {
		return nil
	}
	at, dated := logTime(e.Timestamp, now)
	beforeFork := s.HasParent && (s.Started == nil || dated && !at.After(*s.Started))
	if e.Type == "turn_context" && !beforeFork {
		s.Model = safeCodexModel(p.Model)
		s.ChildTurn = s.ChildTurn || dated
	}
	if e.Type != "event_msg" || p.Type != "token_count" {
		return nil
	}
	if quota != nil && dated && !beforeFork && (!s.HasParent || s.ChildTurn) {
		var rate struct {
			AccountID json.RawMessage `json:"account_id"`
		}
		_ = json.Unmarshal(p.Rate, &rate)
		account := s.AccountRef
		if len(p.AccountID) > 0 {
			account = rolloutAccount(p.AccountID)
		}
		if len(rate.AccountID) > 0 {
			ref := rolloutAccount(rate.AccountID)
			if len(p.AccountID) > 0 && account != ref {
				account = ""
			} else {
				account = ref
			}
		}
		for _, window := range q.Codex(p.Rate) {
			key := [3]string{window.ID, window.Group, account}
			if prior, ok := quota[key]; !ok || at.After(prior.At) {
				quota[key] = q.TimedWindow{At: at, Window: window, AccountRef: account}
			}
		}
	}
	if p.Info == nil {
		return nil
	}
	total, last := p.Info.Total.valid(), p.Info.Last.valid()
	if total == nil && last == nil {
		return nil
	}
	if beforeFork || s.HasParent && !dated && !s.ChildTurn {
		// Copied history supplies a counter baseline, never a child request.
		if !s.ChildTurn {
			s.Total = total
		}
		return nil
	}
	prior, first := s.Total, !s.SeenCounter
	s.Total, s.SeenCounter = total, true
	var diff *codexCounters
	if prior != nil && total != nil {
		var unchanged bool
		diff, unchanged = counterDelta(prior, total)
		if unchanged {
			return nil // quota-only re-emission of the same usage.
		}
	}
	count := last
	if count == nil {
		count = diff
	}
	cumulativeOnly := count == nil && first && total != nil && !s.HasParent
	if cumulativeOnly {
		count = total
	}
	if count == nil {
		return nil
	}
	model := safeCodexModel(p.Model)
	if model == "" {
		model = s.Model
	}
	signature := total
	if signature == nil {
		signature = last
	}
	raw, _ := json.Marshal(signature)
	eventTime := e.Timestamp
	if dated {
		eventTime = at.UTC().Format(time.RFC3339Nano)
	}
	includesReasoning := true
	r := &Record{ReceiptID: digest([]byte(eventTime + "\n" + string(raw))), Source: "codex-rollout",
		Model: model, Input: count.Input, CacheRead: count.CachedInput, Output: count.Output,
		Total: count.Total, OutputIncludesReasoning: &includesReasoning}
	if !cumulativeOnly {
		r.date(e.Timestamp, now)
	}
	if !r.hasCounts() {
		return nil
	}
	return r
}

func rolloutAccount(raw json.RawMessage) string {
	var id string
	if json.Unmarshal(raw, &id) != nil || !codexAccountID.MatchString(id) {
		return ""
	}
	return digest([]byte(id))
}

func safeCodexModel(model string) string {
	if codexModel.MatchString(model) {
		return model
	}
	return ""
}

// A decreasing cumulative counter is a reset. Use a separately reported
// last_token_usage for that event, since subtraction cannot recover its delta.
func counterDelta(previous, current *codexCounters) (*codexCounters, bool) {
	p, c := previous.counts(), current.counts()
	delta := make([]*int64, len(c))
	changed := false
	for i, n := range c {
		if n == nil || p[i] == nil {
			continue
		}
		difference := *n - *p[i]
		if difference < 0 {
			return nil, false
		}
		delta[i] = &difference
		changed = changed || difference > 0
	}
	if !changed {
		one, _ := json.Marshal(previous)
		two, _ := json.Marshal(current)
		return nil, bytes.Equal(one, two)
	}
	return (&codexCounters{delta[0], delta[1], delta[2], delta[3], delta[4]}).valid(), false
}
