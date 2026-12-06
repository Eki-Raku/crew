package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"math/big"
	"slices"
	"strings"
	"time"
	_ "time/tzdata"
)

const mvpUsageHistoryOp = "usage.history.read"

const usageHistoryRequestPredicate = `json_type(body,'$.data.request_usage')='object'`
const usageHistoryChannelJoin = ` JOIN channels c ON c.id=json_extract(body,'$.data.channel_id')`
const usageHistoryNativeID = `json_extract(body,'$.data.request_usage.native_session_id')`
const machineUsageNote = "统计本机 Claude、Codex 和 Antigravity 的已采样用量，包含 Crew 内外的会话。"

var usageHistoryDatedSQL = `SELECT json_extract(body,'$.data.sampled_at'),c.app_id,
	json_extract(body,'$.data.meter.model'),json_extract(body,'$.data.estimated'),json_extract(body,'$.data.meter.token_breakdown'),usage_scope
	FROM events INDEXED BY resource_history_instant` + usageHistoryChannelJoin + ` WHERE project_id=? AND ` + resourceHistoryPredicate + ` AND ` +
	resourceHistoryInstant + `>=? AND ` + resourceHistoryInstant + `<? AND ` + usageHistoryRequestPredicate

const usageHistoryUndatedFrom = `SELECT c.app_id,c.id,` + usageHistoryNativeID + `,usage_scope
	FROM events` + usageHistoryChannelJoin + ` WHERE json_extract(body,'$.event')='resource.observed'
	AND json_type(body,'$.data.sampled_at')='null' AND ` + usageHistoryRequestPredicate

const usageHistoryUndatedSQL = usageHistoryUndatedFrom + ` AND project_id=? GROUP BY c.app_id,c.id,3,usage_scope`
const localUsageUndatedSQL = `SELECT provider,provider,native_id,usage_scope FROM local_request_usage
	WHERE sampled_at IS NULL GROUP BY provider,native_id`

var localUsageDatedSQL = `SELECT sampled_at,provider,model,0,token_breakdown,usage_scope FROM local_request_usage
	WHERE sampled_at IS NOT NULL AND ` + localUsageInstant + `>=? AND ` + localUsageInstant + `<?`

type usageHistoryQuery struct {
	From     string   `json:"from"`
	To       string   `json:"to"`
	TZ       string   `json:"tz"`
	Channels []string `json:"channel_ids,omitempty"`
	Project  string   `json:"project_id,omitempty"`
}

type tokenUsageBucket struct {
	Start                   string   `json:"start"`
	ChannelID               string   `json:"channel_id"`
	Model                   *string  `json:"model"`
	Requests                int64    `json:"requests"`
	CrewRequests            int64    `json:"crew_requests"`
	FreshInput              *big.Int `json:"fresh_input"`
	CacheRead               *big.Int `json:"cache_read"`
	CacheWrite              *big.Int `json:"cache_write"`
	Output                  *big.Int `json:"output"`
	InputSemantics          string   `json:"input_semantics"`
	OutputIncludesReasoning *bool    `json:"output_includes_reasoning"`
	Estimated               bool     `json:"estimated"`
}

type tokenUsageHistory struct {
	TZ          string             `json:"tz"`
	From        string             `json:"from"`
	To          string             `json:"to"`
	Granularity string             `json:"granularity"`
	Buckets     []tokenUsageBucket `json:"buckets"`
	Coverage    tokenUsageCoverage `json:"coverage"`
}

type tokenUsageCoverage struct {
	Status                       string   `json:"status"`
	UndatedSessions              int      `json:"undated_sessions"`
	MissingFields                []string `json:"missing_fields"`
	CacheWriteUnreportedChannels []string `json:"cache_write_unreported_channels"`
	Notes                        []string `json:"notes,omitempty"`
}

type usageBucketKey struct {
	start, channel, model string // Empty model is unknown.
	estimated             bool
}

type usageSessionKey struct{ channel, native string }

func mvpReadUsageHistory(ctx context.Context, tx *sql.Tx, raw json.RawMessage) (tokenUsageHistory, error) {
	var q usageHistoryQuery
	if err := decode(raw, &q); err != nil {
		return tokenUsageHistory{}, invalid("用量历史查询参数格式无效。")
	}
	if strings.TrimSpace(q.Project) != q.Project {
		return tokenUsageHistory{}, invalid("项目编号格式无效。")
	}
	for _, channel := range q.Channels {
		if strings.TrimSpace(channel) != channel {
			return tokenUsageHistory{}, invalid("渠道编号格式无效。")
		}
	}
	loc, err := time.LoadLocation(q.TZ)
	if err != nil || q.TZ == "Local" {
		return tokenUsageHistory{}, invalid("请使用有效的 IANA 时区。")
	}
	from, lo, _ := mvpEventInstant(q.From)
	to, hi, _ := mvpEventInstant(q.To)
	if lo == "" || hi == "" || instantKey(lo) >= instantKey(hi) {
		return tokenUsageHistory{}, invalid("查询起止时间须带 RFC 3339 偏移，且起始时间须早于结束时间。")
	}
	if !withinMVPLocalDays(from, to, lo, hi, loc, 31) {
		return tokenUsageHistory{}, invalid("查询区间最多为 31 个当地自然日。")
	}
	q.From, q.To = lo, hi
	history := tokenUsageHistory{TZ: q.TZ, From: lo, To: hi, Granularity: "hour", Buckets: []tokenUsageBucket{},
		Coverage: tokenUsageCoverage{Status: "unknown", MissingFields: []string{}, CacheWriteUnreportedChannels: []string{}}}
	projects, err := usageHistoryProjects(ctx, tx, q.Project)
	if err != nil {
		return history, err
	}
	if q.Project == "" {
		// The local journal has no project ID.
		projects = append(projects, "")
		history.Coverage.Notes = []string{machineUsageNote}
	}
	buckets := map[usageBucketKey]*tokenUsageBucket{}
	undated := map[usageSessionKey]bool{}
	cacheWriteReported := map[string]bool{}
	for _, project := range projects {
		if err := collectUsageBuckets(ctx, tx, project, q, loc, buckets, cacheWriteReported); err != nil {
			return history, err
		}
		if err := collectUndatedUsage(ctx, tx, project, q, undated); err != nil {
			return history, err
		}
	}
	missing := map[string]bool{}
	for _, bucket := range buckets {
		history.Buckets = append(history.Buckets, *bucket)
		for field, sum := range map[string]*big.Int{"fresh_input": bucket.FreshInput, "cache_read": bucket.CacheRead,
			"cache_write": bucket.CacheWrite, "output": bucket.Output} {
			if sum == nil {
				missing[field] = true
			}
		}
	}
	slices.SortFunc(history.Buckets, compareUsageBuckets)
	for field := range missing {
		history.Coverage.MissingFields = append(history.Coverage.MissingFields, field)
	}
	for channel, reported := range cacheWriteReported {
		if !reported {
			history.Coverage.CacheWriteUnreportedChannels = append(history.Coverage.CacheWriteUnreportedChannels, channel)
		}
	}
	slices.Sort(history.Coverage.MissingFields)
	slices.Sort(history.Coverage.CacheWriteUnreportedChannels)
	history.Coverage.UndatedSessions = len(undated)
	switch {
	case len(undated) > 0 || len(missing) > 0:
		history.Coverage.Status = "partial"
	case len(buckets) > 0:
		history.Coverage.Status = "complete"
	}
	return history, nil
}

func usageHistoryProjects(ctx context.Context, tx *sql.Tx, project string) ([]string, error) {
	if project != "" {
		var id string
		err := tx.QueryRowContext(ctx, "SELECT id FROM projects WHERE id=?", project).Scan(&id)
		return []string{id}, noRows(err, "project")
	}
	rows, err := tx.QueryContext(ctx, "SELECT id FROM projects")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var projects []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		projects = append(projects, id)
	}
	return projects, rows.Err()
}

func collectUsageBuckets(ctx context.Context, tx *sql.Tx, project string, q usageHistoryQuery, loc *time.Location,
	buckets map[usageBucketKey]*tokenUsageBucket, cacheWriteReported map[string]bool) error {
	from, to := instantKey(q.From), instantKey(q.To)
	query, args := usageHistoryDatedSQL, []any{project, from, to}
	if project == "" {
		query, args = localUsageDatedSQL, []any{from, to}
	}
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var at, channel, scope string
		var model *string
		var estimated bool
		var raw []byte
		if err := rows.Scan(&at, &channel, &model, &estimated, &raw, &scope); err != nil {
			return err
		}
		if q.Project != "" && scope != "crew" || q.Channels != nil && !slices.Contains(q.Channels, channel) {
			continue
		}
		instant, err := time.Parse(time.RFC3339Nano, at)
		if err != nil {
			return err
		}
		var b requestTokenBreakdown
		if err := json.Unmarshal(raw, &b); err != nil {
			return err
		}
		key := usageBucketKey{start: usageHourStart(instant, loc), channel: channel, estimated: estimated}
		if model != nil {
			key.model = *model
		}
		bucket := buckets[key]
		if bucket == nil {
			bucket = &tokenUsageBucket{Start: key.start, ChannelID: channel, Model: model, Estimated: estimated,
				InputSemantics: b.InputSemantics, OutputIncludesReasoning: b.OutputIncludesReasoning,
				FreshInput: new(big.Int), CacheRead: new(big.Int), CacheWrite: new(big.Int), Output: new(big.Int)}
			buckets[key] = bucket
		}
		bucket.add(b)
		if scope == "crew" {
			bucket.CrewRequests++
		}
		cacheWriteReported[channel] = cacheWriteReported[channel] || b.CacheWrite != nil
	}
	return rows.Err()
}

func collectUndatedUsage(ctx context.Context, tx *sql.Tx, project string, q usageHistoryQuery, undated map[usageSessionKey]bool) error {
	query, args := usageHistoryUndatedSQL, []any{project}
	if project == "" {
		query, args = localUsageUndatedSQL, nil
	}
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var channel, scope string
		var key usageSessionKey
		if err := rows.Scan(&channel, &key.channel, &key.native, &scope); err != nil {
			return err
		}
		if (q.Project == "" || scope == "crew") && (q.Channels == nil || slices.Contains(q.Channels, channel)) {
			undated[key] = true
		}
	}
	return rows.Err()
}

func usageHourStart(instant time.Time, loc *time.Location) string {
	local := instant.In(loc)
	// Subtract within the same offset so the two fall-back hours stay distinct.
	start := instant.Add(-time.Duration(local.Minute())*time.Minute - time.Duration(local.Second())*time.Second - time.Duration(local.Nanosecond()))
	if transition, _ := local.ZoneBounds(); !transition.IsZero() && start.Before(transition) {
		// Some zones shift by part of an hour. That bucket starts at the transition.
		start = transition
	}
	return start.UTC().Format(time.RFC3339)
}

func (bucket *tokenUsageBucket) add(b requestTokenBreakdown) {
	add := func(sum *big.Int, count *int64) *big.Int {
		if sum == nil || count == nil {
			return nil
		}
		return sum.Add(sum, big.NewInt(*count))
	}
	bucket.Requests++
	bucket.FreshInput = add(bucket.FreshInput, b.FreshInput)
	bucket.CacheRead = add(bucket.CacheRead, b.CacheRead)
	bucket.CacheWrite = add(bucket.CacheWrite, b.CacheWrite)
	bucket.Output = add(bucket.Output, b.Output)
	if bucket.OutputIncludesReasoning != nil && (b.OutputIncludesReasoning == nil || *bucket.OutputIncludesReasoning != *b.OutputIncludesReasoning) {
		bucket.OutputIncludesReasoning = nil
	}
}

func compareUsageBuckets(a, b tokenUsageBucket) int {
	if order := strings.Compare(a.Start, b.Start); order != 0 {
		return order
	}
	if order := strings.Compare(a.ChannelID, b.ChannelID); order != 0 {
		return order
	}
	switch {
	case a.Model != nil && b.Model != nil:
		if order := strings.Compare(*a.Model, *b.Model); order != 0 {
			return order
		}
	case a.Model == nil && b.Model != nil:
		return 1
	case a.Model != nil && b.Model == nil:
		return -1
	}
	if a.Estimated == b.Estimated {
		return 0
	}
	if a.Estimated {
		return 1
	}
	return -1
}
