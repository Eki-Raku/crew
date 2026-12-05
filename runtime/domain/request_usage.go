package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

// NativeRequestUsage is parsed by a trusted host. The caller supplies one delta
// per request. ReceiptID is the stable native identity: Claude message ID (and
// request ID when needed), the Codex counter signature with native event time,
// or the Antigravity step index. The store also keys by channel and session.
type NativeRequestUsage struct {
	ProjectID, ChannelID, NativeSessionID, ReceiptID string
	Source                                           string
	// OccurredAt is nil when the source cannot place the request in an hour.
	// SourceOffset preserves the original offset if OccurredAt was normalized.
	// Use -00:00 for a known UTC instant with an unreported source offset.
	OccurredAt   *time.Time
	SourceOffset string
	// Model is the actual provider model if known. Mark an orchestrator alias
	// explicitly if present in the native receipt.
	Model        string
	ModelIsAlias bool
	// InputTokens is the native input count. Codex includes cache reads in it.
	InputTokens, CacheRead, CacheWrite, Output *int64
	OutputIncludesReasoning                    *bool
	// TotalTokens may be supplied when the native total has the same scope and
	// token semantics as the stored breakdown.
	TotalTokens    *int64
	Estimated      bool
	EstimateMethod string
}

type UsageSessionUnattributedError struct{}

func (*UsageSessionUnattributedError) Error() string {
	return "Native usage session has no unambiguous Crew employee and channel binding."
}

type requestTokenBreakdown struct {
	FreshInput              *int64 `json:"fresh_input"`
	CacheRead               *int64 `json:"cache_read"`
	CacheWrite              *int64 `json:"cache_write"`
	Output                  *int64 `json:"output"`
	InputSemantics          string `json:"input_semantics"`
	OutputIncludesReasoning *bool  `json:"output_includes_reasoning"`
}

type usageAttribution struct {
	EmployeeID      string `json:"employee_id"`
	NativeSessionID string `json:"native_session_id"`
}

type requestUsageSample struct {
	resourceSample
	SampledAt *string          `json:"sampled_at"`
	Usage     usageAttribution `json:"request_usage"`
}

// Historical launch facts retain the original channel when a session moves to
// another execution. Current owners also cover sessions registered without a
// managed execution. Never infer ownership from a log's project or model name.
const usageSessionSQL = `SELECT e.employee_id, json_extract(b.body,'$.data.session.id')
	FROM executions e JOIN events b ON b.project_id=e.project_id AND b.event_id='bind:'||e.id
	WHERE e.project_id=?1 AND e.launch_attempted=1
	AND json_extract(e.body,'$.initial_config.channel_id')=?2 AND json_extract(e.body,'$.initial_config.harness')=?3
	AND json_extract(b.body,'$.event')='execution.started' AND json_extract(b.body,'$.data.session.native_id')=?4
	UNION
	SELECT o.employee_id, o.session_id FROM session_owners o JOIN employees w ON w.id=o.employee_id
	LEFT JOIN executions e ON e.id=o.execution_id AND e.project_id=o.project_id AND e.employee_id=o.employee_id
	WHERE o.project_id=?1 AND o.harness=?3 AND o.native_id=?4 AND (
		(e.id IS NULL AND w.channel_id=?2) OR
		(e.launch_attempted=1 AND json_extract(e.body,'$.initial_config.channel_id')=?2
		AND json_extract(e.body,'$.session_id')=o.session_id))
	LIMIT 2`

func usageSessionEmployee(ctx context.Context, tx *sql.Tx, u NativeRequestUsage, provider string) (string, error) {
	rows, err := tx.QueryContext(ctx, usageSessionSQL, u.ProjectID, u.ChannelID, provider, u.NativeSessionID)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	var employee, session string
	if rows.Next() {
		if err := rows.Scan(&employee, &session); err != nil {
			return "", err
		}
		if rows.Next() {
			return "", &UsageSessionUnattributedError{}
		}
	}
	if err := rows.Err(); err != nil {
		return "", err
	}
	if employee == "" {
		return "", &UsageSessionUnattributedError{}
	}
	return employee, nil
}

// RecordRequestUsage persists display-only usage. It does not record a quota
// sample, renew a permit or advance any quota collector state.
func (s *Store) RecordRequestUsage(ctx context.Context, u NativeRequestUsage) error {
	for _, id := range []string{u.ProjectID, u.ChannelID, u.NativeSessionID, u.ReceiptID, u.Source} {
		if strings.TrimSpace(id) == "" {
			return invalid("Request usage requires a project, channel, native session, receipt and source.")
		}
	}
	if u.Estimated && strings.TrimSpace(u.EstimateMethod) == "" {
		return invalid("Estimated request usage requires a measurement method.")
	}
	for _, count := range []*int64{u.InputTokens, u.CacheRead, u.CacheWrite, u.Output, u.TotalTokens} {
		if count != nil && (*count < 0 || *count > maxSafeInteger) {
			return invalid("Request token counts must be nonnegative safe integers or null.")
		}
	}
	f := Fact{ProjectID: u.ProjectID, EventID: eventKey("request-usage", u.ChannelID, u.NativeSessionID, u.ReceiptID),
		SourceKind: "aggregator", SourceRef: "native-request-usage", OccurredAt: u.OccurredAt, SourceOffset: u.SourceOffset}
	var sampledAt *string
	if u.OccurredAt != nil {
		stamp := u.OccurredAt.UTC().Format(time.RFC3339Nano)
		if u.OccurredAt.IsZero() || !validInstant(stamp) || u.OccurredAt.After(time.Now()) {
			return invalid("Invalid request occurrence time.")
		}
		sampledAt = &stamp
		f.TimeBasis = "source"
		switch f.SourceOffset {
		case "-00:00":
			f.SourceOffset = ""
		case "":
			f.SourceOffset = u.OccurredAt.Format("Z07:00")
		}
	}
	if err := validFactTime(f); err != nil {
		return err
	}
	return s.transaction(ctx, func(tx *sql.Tx) error {
		var provider string
		if err := tx.QueryRowContext(ctx, "SELECT app_id FROM channels WHERE id=?", u.ChannelID).Scan(&provider); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return &UsageSessionUnattributedError{}
			}
			return err
		}
		employee, err := usageSessionEmployee(ctx, tx, u, provider)
		if err != nil {
			return err
		}
		// Event IDs are unique within a project. Check the other project journals
		// by their indexed keys in case the physical channel is shared.
		var other bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM projects p CROSS JOIN events e
			WHERE p.id<>? AND e.project_id=p.id AND e.event_id=?)`, u.ProjectID, f.EventID).Scan(&other); err != nil {
			return err
		}
		if other {
			return reject("idempotency_conflict", "Request receipt is already attributed to another project.")
		}
		f.Data, err = requestUsageData(u, sampledAt, provider, employee, f.SourceOffset)
		if err != nil {
			return err
		}
		_, err = writeDisplayFact(ctx, tx, f)
		return err
	})
}

func requestUsageData(u NativeRequestUsage, stamp *string, provider, employee, offset string) (json.RawMessage, error) {
	b := requestTokenBreakdown{FreshInput: u.InputTokens, CacheRead: u.CacheRead, CacheWrite: u.CacheWrite, Output: u.Output,
		InputSemantics: "excludes_cache", OutputIncludesReasoning: u.OutputIncludesReasoning}
	if provider == "codex" {
		b.InputSemantics = "includes_cache"
		b.FreshInput = nil
		if u.InputTokens != nil && u.CacheRead != nil && *u.InputTokens >= *u.CacheRead {
			fresh := *u.InputTokens - *u.CacheRead
			b.FreshInput = &fresh
		}
	}
	breakdown, err := json.Marshal(b)
	if err != nil {
		return nil, err
	}
	var model *string
	if name := strings.TrimSpace(u.Model); name != "" && !u.ModelIsAlias {
		model = &name
	}
	meter, err := json.Marshal(struct {
		resourceMeter
		Model *string `json:"model"`
	}{resourceMeter: resourceMeter{Source: u.Source, TokenBreakdown: breakdown, SampleOffset: offset, EstimateMethod: u.EstimateMethod}, Model: model})
	if err != nil {
		return nil, err
	}
	sample := requestUsageSample{
		resourceSample: resourceSample{Channel: u.ChannelID, Measure: "tokens", Unit: "tokens", Scope: "delta",
			Estimated: u.Estimated, Status: "unknown", Meter: meter},
		SampledAt: stamp, Usage: usageAttribution{EmployeeID: employee, NativeSessionID: u.NativeSessionID},
	}
	total := u.TotalTokens
	if total == nil && b.FreshInput != nil && b.CacheRead != nil && b.CacheWrite != nil && b.Output != nil {
		sum := *b.FreshInput + *b.CacheRead + *b.CacheWrite + *b.Output
		if sum <= maxSafeInteger {
			total = &sum
		}
	}
	if total != nil {
		raw, err := json.Marshal(*total)
		if err != nil {
			return nil, err
		}
		value := json.RawMessage(raw)
		sample.Value = &value
	}
	return json.Marshal(sample)
}
