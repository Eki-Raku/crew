package domain

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"
	"strings"
)

// DisplaySampleBatch is a trusted host's parsed receipt. ID identifies one
// actual read or native receipt; the host reuses it when replaying that receipt.
// AccountRef, when verified by the adapter, is a SHA-256 of the account identity.
type DisplaySampleBatch struct {
	ID          string            `json:"id"`
	Source      string            `json:"source"`
	AttemptedAt string            `json:"attempted_at"`
	AccountRef  string            `json:"account_ref,omitempty"`
	Readings    []json.RawMessage `json:"readings,omitempty"`
	ErrorCode   string            `json:"error_code,omitempty"`
	// The file fallback can still produce an HTTP error or quota readings.
	KeychainDenied bool `json:"-"`
	sampledAt      string
}

// DisplaySampleRoute records which program and native profile the host used.
type DisplaySampleRoute struct {
	AppID, ExecutablePath, ProviderScope, Fingerprint string
	BindingRevision                                   int
}

func (b ChannelBinding) DisplayRoute() DisplaySampleRoute {
	return DisplaySampleRoute{b.AppID, b.ExecutablePath, b.ProviderScope, b.Fingerprint, b.Revision}
}

type ExecutionDisplayTarget struct {
	ProjectID, ChannelID, ExecutionID, RunnerID, NativeSessionID string
	Route                                                        DisplaySampleRoute
}

type ManualDisplayTarget struct {
	ProjectID, ChannelID string
	// Scope identifies the collector context when a shared pool is unproven.
	Scope string
	Route DisplaySampleRoute
}

// ValidateExecutionDisplayBatch lets the host check parsed data before
// journaling it. The database verifies the frozen route and session on import.
func ValidateExecutionDisplayBatch(target ExecutionDisplayTarget, batch DisplaySampleBatch, quotaGroup string) error {
	if err := batch.validate(target.Route.AppID); err != nil {
		return err
	}
	key := displayStateKey(target.ProjectID, target.ChannelID, target.ExecutionID, target.Route, batch.Source, batch.AccountRef)
	for _, raw := range batch.Readings {
		if _, err := displaySampleFact(key, batch, target.ExecutionID, target.NativeSessionID,
			quotaGroup, source{"runner", target.RunnerID}, raw); err != nil {
			return err
		}
	}
	return nil
}

type ChannelSampleState struct {
	LatestAttemptAt    string  `json:"latest_attempt_at"`
	LastSuccessAt      *string `json:"last_success_at"`
	LastErrorCode      *string `json:"last_error_code"`
	LastErrorAt        *string `json:"last_error_at"`
	LastSuccessEventID *string `json:"last_success_event_id"`
	BindingRevision    *int    `json:"binding_revision"`
	BindingIdentity    string  `json:"binding_identity"`
	AccountRef         *string `json:"account_ref"`
}

type sampleStateKey struct {
	project, channel, source, scope, bindingIdentity, accountRef string
	revision                                                     int
}

func displayStateKey(project, channel, scope string, route DisplaySampleRoute, source, accountRef string) sampleStateKey {
	raw, _ := json.Marshal(route)
	binding := hash(raw)
	return sampleStateKey{project, channel, source, eventKey("sample-scope", scope, binding, accountRef), binding, accountRef, route.BindingRevision}
}

// ManualSampleState looks up the active route and account's observation context.
// A caller changing either identity starts with no cached result.
func (s *Store) ManualSampleState(ctx context.Context, target ManualDisplayTarget, source, accountRef string) (*ChannelSampleState, error) {
	return readSampleState(ctx, s.db, displayStateKey(target.ProjectID, target.ChannelID, target.Scope, target.Route, source, accountRef))
}

func readSampleState(ctx context.Context, q queryer, key sampleStateKey) (*ChannelSampleState, error) {
	var state ChannelSampleState
	err := q.QueryRowContext(ctx, `SELECT latest_attempt_at,last_success_at,last_error_code,last_error_at,last_success_event_id,
		binding_revision,binding_identity,account_ref FROM channel_sample_state
		WHERE project_id=? AND channel_id=? AND source=? AND observation_scope_key=?`, key.project, key.channel, key.source, key.scope).
		Scan(&state.LatestAttemptAt, &state.LastSuccessAt, &state.LastErrorCode, &state.LastErrorAt, &state.LastSuccessEventID,
			&state.BindingRevision, &state.BindingIdentity, &state.AccountRef)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &state, nil
}

func (b DisplaySampleBatch) validate(app string) error {
	if strings.TrimSpace(b.ID) == "" || !validInstant(b.AttemptedAt) || instantKey(b.AttemptedAt) > instantKey(utcNow()) {
		return invalid("Display sampling requires a stable receipt and a valid attempt time.")
	}
	if !validDisplaySource(app, b.Source) {
		return invalid("Display source does not belong to the selected program.")
	}
	if b.AccountRef != "" {
		digest, err := hex.DecodeString(b.AccountRef)
		if err != nil || len(digest) != sha256.Size || hex.EncodeToString(digest) != b.AccountRef {
			return invalid("A verified account reference must be a SHA-256 digest.")
		}
	}
	if b.KeychainDenied && (!(app == "claude" && b.Source == "web" || app == "antigravity" && b.Source == "agy-usage") || b.ErrorCode == "") {
		return invalid("A Keychain denial requires a supported credential check.")
	}
	if b.sampledAt != "" && (b.Source != "claude-usage" || !validInstant(b.sampledAt) ||
		instantKey(b.sampledAt) > instantKey(b.AttemptedAt)) {
		return invalid("Invalid Claude usage cache timestamp.")
	}
	if len(b.Readings) > 0 && (b.ErrorCode == "" || b.ErrorCode == "keychain_denied" && b.KeychainDenied) {
		return nil
	}
	if len(b.Readings) != 0 || !slices.Contains([]string{
		"auth_expired", "request_failed", "parse_failed", "not_signed_in", "keychain_denied", "credential_incomplete",
		"cli_missing", "rate_limited", "tos_blocked", "disabled",
	}, b.ErrorCode) {
		return invalid("An attempt must carry display readings or a recognized failure.")
	}
	return nil
}

func validDisplaySource(app, source string) bool {
	switch app {
	case "codex":
		return source == "web" || source == "app-server" || source == "rollout"
	case "antigravity":
		return source == "agy-usage"
	case "claude":
		return source == "web" || source == "stream-json" || source == "claude-usage"
	}
	return false
}

// RecordExecutionDisplay records display measurements against the original
// launch and native binding, including after the execution has ended.
func (s *Store) RecordExecutionDisplay(ctx context.Context, target ExecutionDisplayTarget, batch DisplaySampleBatch) error {
	if err := batch.validate(target.Route.AppID); err != nil {
		return err
	}
	return s.transaction(ctx, func(tx *sql.Tx) error {
		b, err := executionDisplayBinding(ctx, tx, target)
		if err != nil {
			return err
		}
		key := displayStateKey(target.ProjectID, b.ChannelID, target.ExecutionID, target.Route, batch.Source, batch.AccountRef)
		return writeDisplayBatch(ctx, tx, key, batch, target.ExecutionID, target.NativeSessionID, b.QuotaGroupID, source{"runner", target.RunnerID})
	})
}

func executionDisplayBinding(ctx context.Context, tx *sql.Tx, target ExecutionDisplayTarget) (ChannelBinding, error) {
	if slices.Contains([]string{target.ProjectID, target.ChannelID, target.ExecutionID, target.RunnerID, target.NativeSessionID}, "") {
		return ChannelBinding{}, invalid("Missing execution display identity.")
	}
	e, err := runByID(ctx, tx, target.ProjectID, target.ExecutionID)
	if err != nil {
		return ChannelBinding{}, err
	}
	in, err := fetchJSON[DispatchIntent](ctx, tx, "SELECT intent FROM executions WHERE id=? AND launch_attempted=1", e.ID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ChannelBinding{}, conflict("Display source has not entered the launch boundary.")
		}
		return ChannelBinding{}, err
	}
	b := in.Binding
	if in.ProjectID != target.ProjectID || in.ExecutionID != e.ID || in.EmployeeID != e.Employee ||
		in.ChannelID != target.ChannelID || e.Config.ChannelID != in.ChannelID || b.ChannelID != in.ChannelID ||
		in.Harness != e.Config.Harness || b.AppID != in.Harness ||
		in.ChannelRevision != e.ChannelRevision || b.Revision != e.ChannelRevision ||
		b.LocalSubscription != e.LocalSubscription || (b.Revision == 0) != b.LocalSubscription ||
		e.Runner == nil || *e.Runner != target.RunnerID || e.Session == nil || b.DisplayRoute() != target.Route ||
		b.ExecutablePath == "" || b.ProviderScope == "" {
		return ChannelBinding{}, conflict("Display reading does not match the frozen execution route.")
	}
	// The current owner row may have moved on to a later execution.
	var bound bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM events WHERE project_id=? AND event_id=?
		AND json_extract(body,'$.event')='execution.started' AND json_extract(body,'$.source.ref')=?
		AND json_extract(body,'$.data.session.id')=? AND json_extract(body,'$.data.session.native_id')=?)`,
		e.Project, "bind:"+e.ID, target.RunnerID, *e.Session, target.NativeSessionID).Scan(&bound)
	if err != nil {
		return ChannelBinding{}, err
	}
	if !bound {
		return ChannelBinding{}, conflict("Display reading does not match the original native session.")
	}
	return b, nil
}

// RecordManualDisplay records a parsed quota refresh or its failure. resolve
// is the host's program selector for an MVP local subscription.
func (s *Store) RecordManualDisplay(ctx context.Context, target ManualDisplayTarget, batch DisplaySampleBatch, resolve MVPExecutable) error {
	return s.recordManualDisplay(ctx, target, batch, resolve, false)
}

// RecordQuotaMirror retains a default-profile project receipt while the machine
// scope owns automatic provider disablement and the Keychain denial timestamp.
func (s *Store) RecordQuotaMirror(ctx context.Context, target ManualDisplayTarget, batch DisplaySampleBatch, resolve MVPExecutable) error {
	return s.recordManualDisplay(ctx, target, batch, resolve, true)
}

func (s *Store) recordManualDisplay(ctx context.Context, target ManualDisplayTarget, batch DisplaySampleBatch, resolve MVPExecutable, mirror bool) error {
	if strings.TrimSpace(target.Scope) == "" {
		return invalid("Manual display sampling requires an observation scope.")
	}
	if err := batch.validate(target.Route.AppID); err != nil {
		return err
	}
	if target.ProjectID == "" {
		return s.recordMachineQuota(ctx, target, batch)
	}
	return s.transaction(ctx, func(tx *sql.Tx) error {
		var app, kind, ref string
		var enabled, local bool
		err := tx.QueryRowContext(ctx, `SELECT app_id,kind,credential_ref,enabled,
			EXISTS(SELECT 1 FROM mvp_projects WHERE project_id=? AND c.id=project_id||':'||c.app_id)
			FROM channels c WHERE id=? AND (
				EXISTS(SELECT 1 FROM mvp_projects WHERE project_id=? AND c.id=project_id||':'||c.app_id)
				OR EXISTS(SELECT 1 FROM employees e JOIN positions p ON p.id=e.position_id
					WHERE e.channel_id=c.id AND p.project_id=?))`,
			target.ProjectID, target.ChannelID, target.ProjectID, target.ProjectID).Scan(&app, &kind, &ref, &enabled, &local)
		if err != nil {
			return noRows(err, "project channel")
		}
		if app != target.Route.AppID || !enabled && (batch.ErrorCode == "" || len(batch.Readings) > 0) {
			return conflict("Display source does not match an enabled project channel.")
		}
		key := displayStateKey(target.ProjectID, target.ChannelID, target.Scope, target.Route, batch.Source, batch.AccountRef)
		var b ChannelBinding
		if local && kind == "subscription" && target.Route.BindingRevision == 0 {
			b, err = mvpLocalBinding(config{Harness: app, ChannelID: target.ChannelID}, resolve)
			var problem *failure
			if (batch.ErrorCode == "cli_missing" || (batch.Source == "web" || batch.Source == "agy-usage" || batch.Source == "claude-usage") && target.Scope == CollectorScope && target.Route.ExecutablePath == "") &&
				errors.As(err, &problem) && problem.Code == "cli_unavailable" {
				// A missing program can report a failure using the previously
				// selected absolute path and the registered profile.
				if target.Route.ProviderScope != ref || target.Route.Fingerprint != "" {
					return conflict("Missing program does not match the registered profile.")
				}
				if target.Route.ExecutablePath != "" {
					prior, err := readSampleState(ctx, tx, key)
					if err != nil {
						return err
					}
					if !filepath.IsAbs(target.Route.ExecutablePath) || prior == nil {
						return conflict("Missing program has no previous selection for this observation scope.")
					}
				}
				b = ChannelBinding{AppID: app, CredentialRef: ref, ProviderScope: ref,
					ExecutablePath: target.Route.ExecutablePath, LocalSubscription: true}
				err = nil
			}
		} else if batch.ErrorCode == "cli_missing" {
			b, err = latestBinding(ctx, tx, target.ChannelID)
		} else {
			b, err = checkedBinding(ctx, tx, target.ChannelID)
		}
		if err != nil {
			return err
		}
		if target.Route != b.DisplayRoute() || b.ProviderScope == "" || local && b.LocalSubscription && b.CredentialRef != ref {
			return conflict("Display reading does not match the program selected for this channel.")
		}
		if (batch.Source == "web" || batch.Source == "agy-usage" || batch.Source == "claude-usage") && len(batch.Readings) > 0 {
			settings, err := channelCollectorSettings(ctx, tx, target.ChannelID)
			if err != nil {
				return err
			}
			if !settings.WebReadEnabled {
				return conflict("Active quota reads are disabled for this channel.")
			}
		}
		if !mirror && batch.Source == "web" && batch.ErrorCode == "tos_blocked" {
			if _, err := tx.ExecContext(ctx, `INSERT INTO channel_collector_settings(channel_id,web_read_enabled,disabled_reason)
				VALUES(?,0,'tos_blocked') ON CONFLICT(channel_id) DO UPDATE
				SET web_read_enabled=0,disabled_reason='tos_blocked'`, target.ChannelID); err != nil {
				return err
			}
		}
		if mirror {
			batch.KeychainDenied = false
		}
		return writeDisplayBatch(ctx, tx, key, batch, "", "", b.QuotaGroupID, source{"aggregator", "local-quota-collector"})
	})
}

func writeDisplayBatch(ctx context.Context, tx *sql.Tx, key sampleStateKey, batch DisplaySampleBatch, run, native, group string, src source) error {
	var successID string
	write := writeDisplayFact
	if key.project == "" {
		write = writeMachineQuotaFact
	}
	members := make(map[string]bool, len(batch.Readings))
	for _, raw := range batch.Readings {
		f, err := displaySampleFact(key, batch, run, native, group, src, raw)
		if err != nil {
			return err
		}
		if members[f.EventID] {
			return invalid("Display receipt contains duplicate readings of one counter or window.")
		}
		members[f.EventID] = true
		if batch.Source == "rollout" || batch.Source == "stream-json" {
			newer, err := passiveWindowIsNewer(ctx, tx, f)
			if err != nil {
				return err
			}
			if !newer {
				continue
			}
		}
		written, err := write(ctx, tx, f)
		if err != nil {
			return err
		}
		if written {
			successID = f.EventID
		}
	}
	if successID == "" && batch.ErrorCode == "" {
		return nil // Replaying already committed readings does not extend freshness.
	}
	return updateSampleState(ctx, tx, key, batch, successID)
}

// writeDisplayFact adds an idempotent journal fact without updating admission.
func writeDisplayFact(ctx context.Context, tx *sql.Tx, f Fact) (bool, error) {
	seen, err := knownFact(ctx, tx, "resource.observed", f)
	if err != nil || seen {
		return false, err
	}
	err = appendFact(ctx, tx, "resource.observed", f)
	return err == nil, err
}

func displaySampleFact(key sampleStateKey, batch DisplaySampleBatch, run, native, group string, src source, raw json.RawMessage) (Fact, error) {
	f := Fact{ProjectID: key.project, SourceKind: src.Kind, SourceRef: src.Ref}
	a, value, err := parseResourceSample(raw)
	if err != nil {
		return f, err
	}
	if a.Meter == nil || a.Unit == "" || a.Channel != key.channel || a.Execution != "" && a.Execution != run ||
		a.Group != nil && (group == "" || *a.Group != group) ||
		run == "" && (a.Measure != "quota" || a.Scope != "remaining" || a.Status == "unknown") {
		return f, invalid("Display reading requires a meter and the observed channel, execution and quota scope.")
	}
	if err := a.validateMeter(value); err != nil {
		return f, err
	}
	var m resourceMeter
	if err := json.Unmarshal(a.Meter, &m); err != nil {
		return f, err
	}
	if m.Source != batch.Source || m.AccountRef != "" && m.AccountRef != key.accountRef ||
		m.BindingRevision != nil && !meterRevisionMatches(m.BindingRevision, key.revision) {
		return f, conflict("Meter does not match the verified source, account or channel revision.")
	}
	windowID, windowGroup := "", ""
	if m.Window != nil {
		var w meterWindow
		if err := json.Unmarshal(m.Window, &w); err != nil {
			return f, err
		}
		windowID, windowGroup = w.ID, w.Group
	}
	if run == "" && (windowID == "" || a.Value == nil && a.Unit != "permission") {
		return f, invalid("A successful quota refresh requires an observed window.")
	}
	m.AccountRef = key.accountRef
	if key.revision > 0 {
		m.BindingRevision, _ = json.Marshal(key.revision)
	}
	a.Meter, err = json.Marshal(m)
	if err != nil {
		return f, err
	}
	a.Execution = run
	f.Data, err = json.Marshal(a)
	f.EventID = eventKey("display", key.channel, key.scope, key.source, run, native, batch.ID, a.Measure, m.Model, m.CounterID, windowID, windowGroup)
	return f, err
}

func updateSampleState(ctx context.Context, tx *sql.Tx, key sampleStateKey, batch DisplaySampleBatch, event string) error {
	// Last success is tracked independently so a delayed success can still
	// supply the previous value when the newest attempt has failed.
	newer := instantKeySQL("excluded.latest_attempt_at") + ">" + instantKeySQL("latest_attempt_at")
	tiedSuccess := instantKeySQL("excluded.latest_attempt_at") + "=" + instantKeySQL("latest_attempt_at") +
		" AND excluded.last_error_code IS NULL"
	newerSuccess := "excluded.last_success_at IS NOT NULL AND (last_success_at IS NULL OR " +
		instantKeySQL("excluded.last_success_at") + ">" + instantKeySQL("last_success_at") + ")"
	newerDenial := "excluded.keychain_denied_at IS NOT NULL AND (keychain_denied_at IS NULL OR " +
		instantKeySQL("excluded.keychain_denied_at") + ">" + instantKeySQL("keychain_denied_at") + ")"
	attempt, code := batch.AttemptedAt, batch.ErrorCode
	success := attempt
	if batch.sampledAt != "" {
		success = batch.sampledAt
	}
	table, project, projectValue := "channel_sample_state", "project_id,", "?,"
	args := []any{key.project}
	if key.project == "" {
		table, project, projectValue = "machine_channel_sample_state", "", ""
		args = nil
	}
	args = append(args, key.channel, key.source, key.scope, attempt, event, success, code, code, attempt, event, key.revision,
		key.bindingIdentity, key.accountRef, batch.KeychainDenied, attempt)
	_, err := tx.ExecContext(ctx, `INSERT INTO `+table+`(`+project+`channel_id,source,observation_scope_key,
		latest_attempt_at,last_success_at,last_error_code,last_error_at,last_success_event_id,binding_revision,binding_identity,account_ref,keychain_denied_at)
		VALUES(`+projectValue+`?,?,?,?,CASE WHEN ?<>'' THEN ? END,nullif(?,''),CASE WHEN ?<>'' THEN ? END,nullif(?,''),nullif(?,0),?,nullif(?,''),CASE WHEN ? THEN ? END)
		ON CONFLICT(`+project+`channel_id,source,observation_scope_key) DO UPDATE SET
		latest_attempt_at=CASE WHEN `+newer+` THEN excluded.latest_attempt_at ELSE latest_attempt_at END,
		last_error_code=CASE WHEN `+newer+` OR `+tiedSuccess+` THEN excluded.last_error_code ELSE last_error_code END,
		last_error_at=CASE WHEN `+newer+` OR `+tiedSuccess+` THEN excluded.last_error_at ELSE last_error_at END,
		last_success_at=CASE WHEN `+newerSuccess+` THEN excluded.last_success_at ELSE last_success_at END,
		last_success_event_id=CASE WHEN `+newerSuccess+` THEN excluded.last_success_event_id ELSE last_success_event_id END,
		keychain_denied_at=CASE WHEN `+newerDenial+` THEN excluded.keychain_denied_at ELSE keychain_denied_at END
		WHERE `+newer+` OR (`+tiedSuccess+` AND last_error_code IS NOT NULL) OR (`+newerSuccess+`) OR (`+newerDenial+`)`, args...)
	return err
}
