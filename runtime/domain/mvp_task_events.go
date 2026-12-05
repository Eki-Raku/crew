package domain

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"regexp"
	"strings"
	"sync"
	"time"
)

const mvpTaskEventsOp = "task.events.read"

type mvpTaskEvent struct {
	Project          string  `json:"project_id"`
	ID               string  `json:"event_id"`
	Seq              int64   `json:"seq"`
	Type             string  `json:"type"`
	Task             string  `json:"task_id"`
	Title            string  `json:"task_title"`
	Execution        string  `json:"execution_id"`
	ExecutionVersion int     `json:"execution_version"`
	At               string  `json:"at"`
	RecordedAt       *string `json:"recorded_at"`
	TimeBasis        string  `json:"time_basis"`
	SourceOffset     *string `json:"source_offset"`
}

type mvpTaskEventCoverage struct {
	From           string  `json:"from"`
	To             string  `json:"to"`
	VerifiedFrom   *string `json:"verified_from"`
	VerifiedTo     *string `json:"verified_to"`
	Status         string  `json:"status"`
	UndatedResults int     `json:"undated_results"`
}

type mvpTaskEventResults struct {
	Passed      int      `json:"passed"`
	Returned    int      `json:"returned"`
	Failed      int      `json:"failed"`
	SuccessRate *float64 `json:"success_rate"`
}

type mvpTaskEventPage struct {
	Project        string               `json:"project_id"`
	TZ             string               `json:"tz"`
	HighSeq        int64                `json:"high_seq"`
	GeneratedAt    string               `json:"generated_at"`
	Events         []mvpTaskEvent       `json:"events"`
	Coverage       mvpTaskEventCoverage `json:"coverage"`
	Results        mvpTaskEventResults  `json:"results"`
	NextPageCursor *string              `json:"next_page_cursor"`
}

type mvpEventRange struct {
	Op      string `json:"op"`
	Project string `json:"project_id"`
	From    string `json:"from"`
	To      string `json:"to"`
	TZ      string `json:"tz"`
}

type mvpTaskEventCursor struct {
	mvpEventRange
	HighSeq        int64  `json:"high_seq"`
	LastSeq        int64  `json:"last_seq"`
	UndatedResults int    `json:"undated_results"`
	GeneratedAt    string `json:"generated_at"`
}

// Parse offsets strictly and keep journal precision beyond time.Time's nanoseconds.
const mvpSourceOffsetPattern = `Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9]`

var (
	mvpOffsetInstant = regexp.MustCompile(`^([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2})(\.[0-9]+)?(` + mvpSourceOffsetPattern + `)$`)
	mvpSourceOffset  = regexp.MustCompile(`^(?:` + mvpSourceOffsetPattern + `)$`)
)

func mvpEventInstant(stamp string) (time.Time, string, string) {
	match := mvpOffsetInstant.FindStringSubmatch(stamp)
	if match == nil {
		return time.Time{}, "", ""
	}
	instant, err := time.Parse(time.RFC3339, match[1]+match[3])
	if err != nil || instant.UTC().Year() < 0 || instant.UTC().Year() > 9999 {
		return time.Time{}, "", ""
	}
	frac := strings.TrimRight(match[2], "0")
	if frac == "." {
		frac = ""
	}
	return instant, instant.UTC().Format("2006-01-02T15:04:05") + frac + "Z", match[3]
}

func mvpTaskEventParams(raw json.RawMessage, fields map[string]json.RawMessage) (mvpEventRange, int, error) {
	q := mvpEventRange{TZ: "Asia/Taipei"}
	if err := json.Unmarshal(raw, &q); err != nil || strings.TrimSpace(q.Project) == "" {
		return q, 0, invalid("请指定项目和有效的查询区间。")
	}
	q.Op = mvpTaskEventsOp
	if value, present := fields["tz"]; present && string(value) == "null" {
		return q, 0, invalid("请使用有效的 IANA 时区。")
	}
	loc, err := time.LoadLocation(q.TZ)
	if err != nil || q.TZ == "" || q.TZ == "Local" {
		return q, 0, invalid("请使用有效的 IANA 时区。")
	}
	from, lo, _ := mvpEventInstant(q.From)
	to, hi, _ := mvpEventInstant(q.To)
	if lo == "" || hi == "" || instantKey(lo) >= instantKey(hi) {
		return q, 0, invalid("查询起止时间须带 RFC 3339 偏移，且起始时间须早于结束时间。")
	}
	// Compare wall-clock times 31 calendar days apart in the requested zone.
	local := func(at time.Time) time.Time {
		at = at.In(loc)
		return time.Date(at.Year(), at.Month(), at.Day(), at.Hour(), at.Minute(), at.Second(), 0, time.UTC)
	}
	_, fromFraction, _ := strings.Cut(instantKey(lo), ".")
	_, toFraction, _ := strings.Cut(instantKey(hi), ".")
	last := local(from).AddDate(0, 0, 31)
	if end := local(to); end.After(last) || end.Equal(last) && toFraction > fromFraction {
		return q, 0, invalid("查询区间最多为 31 个当地自然日。")
	}
	q.From, q.To = lo, hi
	limit := 100
	if value, present := fields["limit"]; present {
		limit = 0
		if json.Unmarshal(value, &limit) != nil || limit < 1 || limit > 500 {
			return q, 0, invalid("每页条数须为 1 至 500 的整数。")
		}
	}
	return q, limit, nil
}

// Cursors are process-scoped and bind to the store. Restarting the host
// requires reading the first page again.
var mvpEventCursorKey = sync.OnceValues(func() ([32]byte, error) {
	var key [32]byte
	_, err := rand.Read(key[:])
	return key, err
})

func (s *Store) mvpEventCursorMAC(payload []byte) ([]byte, error) {
	key, err := mvpEventCursorKey()
	if err != nil {
		return nil, err
	}
	mac := hmac.New(sha256.New, key[:])
	mac.Write([]byte(s.dir))
	mac.Write([]byte{0})
	mac.Write(payload)
	return mac.Sum(nil), nil
}

func (s *Store) mvpDecodeEventCursor(raw json.RawMessage, q mvpEventRange, currentHigh int64) (mvpTaskEventCursor, error) {
	var c mvpTaskEventCursor
	bad := reject("cursor_invalid", "分页游标无效或与当前查询不符。")
	var token string
	if json.Unmarshal(raw, &token) != nil {
		return c, bad
	}
	decoded, err := base64.RawURLEncoding.Strict().DecodeString(token)
	if err != nil || len(decoded) <= sha256.Size || base64.RawURLEncoding.EncodeToString(decoded) != token {
		return c, bad
	}
	signature, payload := decoded[:sha256.Size], decoded[sha256.Size:]
	want, err := s.mvpEventCursorMAC(payload)
	if err != nil {
		return c, err
	}
	if !hmac.Equal(signature, want) || json.Unmarshal(payload, &c) != nil || c.mvpEventRange != q ||
		c.LastSeq < 1 || c.LastSeq >= c.HighSeq || c.HighSeq > currentHigh {
		return c, bad
	}
	return c, nil
}

type mvpTaskEventExecution struct {
	target        mvpTimeTarget
	title         string
	version       int
	runner        string
	sessionID     string
	upstream      string
	claimArtifact sql.NullString
	datedFailure  bool
	datedReview   bool
}

func mvpTaskEventExecutions(ctx context.Context, tx *sql.Tx, project string) (map[string]*mvpTaskEventExecution, error) {
	rows, err := tx.QueryContext(ctx, `SELECT t.id,t.title,e.id,e.employee_id,e.state,
		row_number() OVER (PARTITION BY t.id ORDER BY e.rowid),
		coalesce(e.claimed_by,''),coalesce(json_extract(e.body,'$.session_id'),''),
		coalesce(json_extract(e.body,'$.upstream_ref'),''),
		coalesce(json_extract(b.body,'$.data.session.native_id'),s.native_id,''),
		a.locator,a.version,r.outcome,c.body,ack.version
		FROM mvp_tasks t JOIN executions e ON e.project_id=t.project_id AND e.task_id=t.id
		LEFT JOIN events b ON b.project_id=e.project_id AND b.event_id='bind:'||e.id
			AND json_extract(b.body,'$.event')='execution.started'
		LEFT JOIN session_owners s ON s.project_id=e.project_id AND s.execution_id=e.id AND s.employee_id=e.employee_id
		LEFT JOIN artifacts a ON a.project_id=e.project_id AND a.execution_id=e.id AND a.artifact_id='reply'
		LEFT JOIN mvp_reviews r ON r.project_id=e.project_id AND r.task_id=e.task_id AND r.execution_id=e.id
		LEFT JOIN mvp_claims c ON c.execution_id=e.id
		LEFT JOIN artifacts ack ON ack.project_id=e.project_id AND ack.execution_id=e.id AND ack.artifact_id='native-reply'
		WHERE t.project_id=? AND `+mvpPublicTask, project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	runs := make(map[string]*mvpTaskEventExecution)
	for rows.Next() {
		x := &mvpTaskEventExecution{target: mvpTimeTarget{run: &MVPExecution{}}}
		run := x.target.run
		var locator, version, outcome sql.NullString
		var claim []byte
		if err := rows.Scan(&x.target.task, &x.title, &run.ID, &run.Employee, &run.State, &x.version,
			&x.runner, &x.sessionID, &x.upstream, &run.Session, &locator, &version, &outcome, &claim, &x.claimArtifact); err != nil {
			return nil, err
		}
		if locator.Valid && version.Valid && locator.String != "" && version.String != "" {
			run.Artifact = &mvpArtifact{ID: "reply", Version: version.String, locator: locator.String}
		}
		if outcome.Valid {
			run.Review = &mvpReview{Outcome: outcome.String, Run: run.ID}
		}
		if claim != nil {
			if err := json.Unmarshal(claim, &run.Claim); err != nil {
				return nil, err
			}
		}
		runs[run.ID] = x
	}
	return runs, rows.Err()
}

func (x *mvpTaskEventExecution) projectEvent(project, id string, seq int64, evt mvpTimingEvent) mvpTaskEvent {
	result := mvpTaskEvent{Project: project, ID: id, Seq: seq, Task: x.target.task, Title: x.title,
		Execution: x.target.run.ID, ExecutionVersion: x.version}
	run := x.target.run
	var stamp string
	switch evt.Kind {
	case "case.employee_claimed":
		claim := run.Claim
		if claim == nil || claim.Evidence == nil || run.Session == "" || claim.Evidence.Ref != "native-reply" ||
			!x.claimArtifact.Valid || x.claimArtifact.String == "" || claim.Evidence.Version != x.claimArtifact.String ||
			claim.Evidence.At.IsZero() {
			return result
		}
		x.target.attach(seq, evt)
		if claim.EventSeq == seq {
			result.Type, result.TimeBasis, stamp = "claimed", "claim_evidence_at", claim.Evidence.At.Format(time.RFC3339Nano)
		}
	case "task.reviewed":
		x.target.attach(seq, evt)
		if run.Review != nil && run.Review.EventSeq == seq {
			result.Type, result.TimeBasis, stamp = "returned", "review_recorded_at", evt.RecordedAt
			if run.Review.Outcome == "accepted" {
				result.Type = "review_passed"
			}
		}
	case "execution.state":
		switch {
		case evt.Data.State == "exited":
			x.target.attach(seq, evt)
			if run.Delivery != nil && run.Delivery.EventSeq == seq {
				result.Type, result.TimeBasis, stamp = "delivered", "occurred_at", evt.OccurredAt
			}
		case evt.Data.State == "failed" && run.State == "failed" && !x.datedFailure && x.acceptsFailure(evt.Source):
			result.Type, result.TimeBasis, stamp = "failed", "occurred_at", evt.OccurredAt
			if evt.TimeBasis == "host_confirmed" || id == eventKey("mvp-stage-failed", run.ID) && evt.Source == (source{"runner", "local-project-runner"}) {
				result.TimeBasis = "host_confirmed_at"
			}
		}
	}
	var offset string
	_, result.At, offset = mvpEventInstant(stamp)
	if result.At == "" || result.At == (time.Time{}).Format(time.RFC3339) {
		result.At = ""
		return result
	}
	if _, recorded, _ := mvpEventInstant(evt.RecordedAt); recorded != "" {
		result.RecordedAt = &recorded
	}
	if offset == "Z" {
		offset = "" // Old UTC values may have been normalized before journaling.
	}
	if result.TimeBasis == "occurred_at" && mvpSourceOffset.MatchString(evt.SourceOffset) {
		offset = evt.SourceOffset
	}
	if offset != "" && offset != "-00:00" {
		result.SourceOffset = &offset
	}
	return result
}

func (x *mvpTaskEventExecution) acceptsFailure(src source) bool {
	if src.Ref == "" {
		return false
	}
	switch src.Kind {
	case "runner":
		// The writer allows closing an unclaimed reservation before launch.
		return x.runner == "" || x.runner == src.Ref
	case "native":
		return x.sessionID != "" && (src.Ref == x.target.run.Session || src.Ref == x.sessionID || src.Ref == x.upstream)
	}
	return false
}

func (s *Store) mvpReadTaskEvents(ctx context.Context, tx *sql.Tx, raw json.RawMessage, fields map[string]json.RawMessage) (mvpTaskEventPage, error) {
	q, limit, err := mvpTaskEventParams(raw, fields)
	if err != nil {
		return mvpTaskEventPage{}, err
	}
	var currentHigh int64
	err = tx.QueryRowContext(ctx, `SELECT coalesce((SELECT max(seq) FROM events WHERE project_id=m.project_id),0)
		FROM mvp_projects m WHERE m.project_id=?`, q.Project).Scan(&currentHigh)
	if err != nil {
		return mvpTaskEventPage{}, noRows(err, "project")
	}
	c := mvpTaskEventCursor{mvpEventRange: q, HighSeq: currentHigh, GeneratedAt: time.Now().UTC().Format(time.RFC3339Nano)}
	if token, present := fields["page_cursor"]; present {
		c, err = s.mvpDecodeEventCursor(token, q, currentHigh)
		if err != nil {
			return mvpTaskEventPage{}, err
		}
	}
	page := mvpTaskEventPage{Project: q.Project, TZ: q.TZ, HighSeq: c.HighSeq, GeneratedAt: c.GeneratedAt,
		Events: make([]mvpTaskEvent, 0, limit), Coverage: mvpTaskEventCoverage{From: q.From, To: q.To, Status: "unknown"}}
	runs, err := mvpTaskEventExecutions(ctx, tx, q.Project)
	if err != nil {
		return mvpTaskEventPage{}, err
	}
	more, err := page.collectTaskEvents(ctx, tx, c, runs, limit)
	if err != nil {
		return mvpTaskEventPage{}, err
	}
	if c.LastSeq == 0 {
		for _, x := range runs {
			run := x.target.run
			if run.State == "failed" && !x.datedFailure {
				c.UndatedResults++
			}
			if run.Review != nil && !x.datedReview {
				c.UndatedResults++
			}
		}
	}
	page.Coverage.UndatedResults = c.UndatedResults
	if c.UndatedResults != 0 {
		page.Coverage.Status = "partial"
	}
	// v9 has no recorded start of complete coverage. The presence of timed
	// journal entries alone cannot establish verified bounds.
	total := page.Results.Passed + page.Results.Returned + page.Results.Failed
	if total > 0 {
		rate := float64(page.Results.Passed) / float64(total)
		page.Results.SuccessRate = &rate
	}
	if more {
		c.LastSeq = page.Events[len(page.Events)-1].Seq
		payload, err := json.Marshal(c)
		if err != nil {
			return mvpTaskEventPage{}, err
		}
		signature, err := s.mvpEventCursorMAC(payload)
		if err != nil {
			return mvpTaskEventPage{}, err
		}
		next := base64.RawURLEncoding.EncodeToString(append(signature, payload...))
		page.NextPageCursor = &next
	}
	return page, nil
}

func (page *mvpTaskEventPage) collectTaskEvents(ctx context.Context, tx *sql.Tx, c mvpTaskEventCursor, runs map[string]*mvpTaskEventExecution, limit int) (bool, error) {
	rows, err := tx.QueryContext(ctx, `SELECT seq,event_id,body FROM events
		WHERE project_id=? AND seq<=? AND (
			json_extract(body,'$.event') IN ('task.reviewed','case.employee_claimed') OR
			(json_extract(body,'$.event')='execution.state' AND json_extract(body,'$.data.state') IN ('exited','failed')))
		ORDER BY seq`, c.Project, c.HighSeq)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	from, to := instantKey(c.From), instantKey(c.To)
	more := false
	for rows.Next() {
		var seq int64
		var id string
		var raw []byte
		if err = rows.Scan(&seq, &id, &raw); err != nil {
			return false, err
		}
		var evt mvpTimingEvent
		if json.Unmarshal(raw, &evt) != nil {
			continue
		}
		runID := evt.Data.Run
		if evt.Kind == "task.reviewed" {
			if evt.Data.Step.Execution == nil {
				continue
			}
			runID = *evt.Data.Step.Execution
		}
		run := runs[runID]
		if run == nil {
			continue
		}
		item := run.projectEvent(c.Project, id, seq, evt)
		if item.At == "" {
			continue
		}
		at := instantKey(item.At)
		inRange := at >= from && at < to
		switch item.Type {
		case "review_passed":
			run.datedReview = true
			if inRange {
				page.Results.Passed++
			}
		case "returned":
			run.datedReview = true
			if inRange {
				page.Results.Returned++
			}
		case "failed":
			run.datedFailure = true
			if inRange {
				page.Results.Failed++
			}
		}
		if inRange && seq > c.LastSeq {
			if len(page.Events) == limit {
				more = true
			} else {
				page.Events = append(page.Events, item)
			}
		}
	}
	return more, rows.Err()
}
