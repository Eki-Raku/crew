package domain

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"
)

// VerifiedRoute comes from the native verifier which identified the executable,
// account and models together. Fingerprint is the lowercase SHA-256 of the program.
type VerifiedRoute struct {
	ProviderScope, ExecutablePath, ExecutableVersion, Fingerprint string
}

// ChannelBinding is one immutable machine-local verification. Its revision is
// independent of the employee configuration revision.
type ChannelBinding struct {
	// LocalSubscription pins an executable selected for launch. It is not
	// an authentication, model or quota verification.
	LocalSubscription                                            bool `json:",omitempty"`
	BillingSource, QuotaGroupID                                  string
	ChannelID, AppID, Kind, CredentialRef, ProviderScope         string
	ExecutablePath, ResolvedPath, ExecutableVersion, Fingerprint string
	AuthMethod, VerifiedAt                                       string
	Models                                                       []string
	Revision                                                     int
	// VerifiedModel records the one actual model proven by this Claude turn.
	VerifiedModel      string `json:",omitempty"`
	ModelEvidenceScope string `json:",omitempty"`
}

type reverifyArgs struct {
	ID             string `json:"channel_id"`
	Expected       int    `json:"expected_revision"`
	CandidateScope string `json:"candidate_scope,omitempty"`
	ModelValue     string `json:"model_value,omitempty"`
}

func needsVerification() error {
	return reject("unavailable", "Verify the existing channel with its native profile and installed program before use.")
}

func verifiedProgram(path, digest string) (string, error) {
	if !filepath.IsAbs(path) || filepath.Clean(path) != path || len(digest) != sha256.Size*2 {
		return "", needsVerification()
	}
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", needsVerification()
	}
	// Inspect before opening to avoid blocking on pipes and other special files.
	before, err := os.Stat(resolved)
	if err != nil || !before.Mode().IsRegular() || (runtime.GOOS != "windows" && before.Mode().Perm()&0111 == 0) {
		return "", needsVerification()
	}
	f, err := os.Open(resolved)
	if err != nil {
		return "", needsVerification()
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !os.SameFile(before, st) {
		return "", needsVerification()
	}
	h := sha256.New()
	if _, err = io.Copy(h, f); err != nil || hex.EncodeToString(h.Sum(nil)) != digest {
		return "", needsVerification()
	}
	target, err := filepath.EvalSymlinks(path)
	if err != nil || target != resolved {
		return "", needsVerification()
	}
	after, err := os.Stat(target)
	if err != nil || !os.SameFile(st, after) || st.Size() != after.Size() || st.ModTime() != after.ModTime() {
		return "", needsVerification()
	}
	return resolved, nil
}

// ChannelBinding retrieves the latest persisted binding and verifies that the
// referenced program is still present. It never discovers or substitutes a route.
func (s *Store) ChannelBinding(ctx context.Context, channelID string) (ChannelBinding, error) {
	return checkedBinding(ctx, s.db, channelID)
}

func latestBinding(ctx context.Context, q queryer, id string) (ChannelBinding, error) {
	var b ChannelBinding
	var raw []byte
	err := q.QueryRowContext(ctx, `SELECT (SELECT body FROM channel_bindings WHERE channel_id=c.id ORDER BY revision DESC LIMIT 1) FROM channels c WHERE c.id=?`, id).Scan(&raw)
	if err != nil {
		return b, noRows(err, "channel")
	}
	if raw == nil {
		return b, needsVerification()
	}
	err = json.Unmarshal(raw, &b)
	return b, err
}

func checkedBinding(ctx context.Context, q queryer, id string) (ChannelBinding, error) {
	b, err := latestBinding(ctx, q, id)
	if err != nil {
		return b, err
	}
	if b.AppID == "claude" && b.VerifiedModel == "" {
		return b, needsVerification()
	}
	actual, err := verifiedProgram(b.ExecutablePath, b.Fingerprint)
	if err != nil || actual != b.ResolvedPath {
		return b, needsVerification()
	}
	return b, nil
}

func bindingForModel(ctx context.Context, q queryer, c config) (ChannelBinding, error) {
	b, err := checkedBinding(ctx, q, c.ChannelID)
	if err != nil {
		return b, err
	}
	if b.Models == nil {
		return b, reject("unavailable", "Verified channel has no confirmed model catalog.")
	}
	if b.AppID != c.Harness || !slices.Contains(b.Models, c.Model) {
		return b, reject("ineligible", "Selected application and model must be verified on this channel.")
	}
	return b, nil
}

func reverifyInput(ctx context.Context, q queryer, raw json.RawMessage) (channelArgs, int, error) {
	var key reverifyArgs
	var a channelArgs
	if err := decode(raw, &key); err != nil {
		return a, 0, err
	}
	if key.Expected < 0 || int64(key.Expected) >= 9007199254740991 {
		return a, 0, invalid("Invalid verification revision.")
	}
	var rev int
	err := q.QueryRowContext(ctx, `SELECT id,app_id,kind,credential_ref,enabled,coalesce((SELECT max(revision) FROM channel_bindings WHERE channel_id=c.id),0) FROM channels c WHERE id=?`, key.ID).Scan(&a.ID, &a.App, &a.Kind, &a.Ref, &a.Enabled, &rev)
	if err != nil {
		return a, rev, noRows(err, "channel")
	}
	if rev != key.Expected {
		return a, rev, conflict("Channel verification revision changed. Read the current channel and retry.")
	}
	a.CandidateScope, a.ModelValue = key.CandidateScope, key.ModelValue
	return a, rev, a.validateSelection()
}

// The candidate snapshot may change while the account stays the same. Only the
// last revision's explicit proof from the same account and installation carries forward.
func (b ChannelBinding) sameModelSource(old ChannelBinding) bool {
	return b.VerifiedModel != "" && old.VerifiedModel != "" && strings.TrimSpace(b.ModelEvidenceScope) != "" &&
		b.ModelEvidenceScope == old.ModelEvidenceScope && b.ProviderScope == old.ProviderScope &&
		b.AppID == old.AppID && b.Kind == old.Kind && b.CredentialRef == old.CredentialRef && b.AuthMethod == old.AuthMethod &&
		b.ExecutablePath == old.ExecutablePath && b.ResolvedPath == old.ResolvedPath &&
		b.Fingerprint == old.Fingerprint && b.ExecutableVersion == old.ExecutableVersion
}

func saveBinding(ctx context.Context, tx *sql.Tx, a channelArgs, p ChannelProbeResult, revision int, create bool) error {
	if p.Route == nil || strings.TrimSpace(p.Route.ProviderScope) == "" || strings.TrimSpace(p.Route.ExecutableVersion) == "" || strings.TrimSpace(p.AuthMethod) == "" {
		return needsVerification()
	}
	route := *p.Route
	resolved, err := verifiedProgram(route.ExecutablePath, route.Fingerprint)
	if err != nil {
		return err
	}
	b := ChannelBinding{
		ChannelID: a.ID, AppID: a.App, Kind: a.Kind, CredentialRef: a.Ref, ProviderScope: route.ProviderScope,
		ExecutablePath: route.ExecutablePath, ResolvedPath: resolved, ExecutableVersion: route.ExecutableVersion, Fingerprint: route.Fingerprint,
		BillingSource: p.BillingSource, QuotaGroupID: p.QuotaGroupID, AuthMethod: p.AuthMethod,
		Models: p.Models, Revision: revision, VerifiedAt: time.Now().UTC().Format(time.RFC3339Nano),
	}
	if a.App == "claude" && a.Kind != "subscription" {
		b.BillingSource, b.QuotaGroupID, p.ModelEvidenceScope = "", "", ""
	}
	if a.ModelValue != "" {
		b.VerifiedModel, b.ModelEvidenceScope = p.Models[0], p.ModelEvidenceScope
		if revision > 1 && b.ModelEvidenceScope != "" {
			previous, err := latestBinding(ctx, tx, a.ID)
			if err != nil {
				return err
			}
			if b.sameModelSource(previous) {
				b.Models = previous.Models
				if !slices.Contains(b.Models, b.VerifiedModel) {
					b.Models = append(b.Models, b.VerifiedModel)
				}
			}
		}
	}
	body, err := json.Marshal(b)
	if err != nil {
		return err
	}
	catalog, err := json.Marshal(b.Models)
	if err != nil {
		return err
	}
	if create {
		_, err = tx.ExecContext(ctx, `INSERT INTO channels(id,app_id,kind,credential_ref,enabled,auth_method,models,verified_at)
			VALUES (?,?,?,?,?,?,?,?)`, a.ID, a.App, a.Kind, a.Ref, a.Enabled, b.AuthMethod, string(catalog), b.VerifiedAt)
	} else {
		_, err = tx.ExecContext(ctx, "UPDATE channels SET auth_method=?,models=?,verified_at=? WHERE id=?", b.AuthMethod, string(catalog), b.VerifiedAt, a.ID)
	}
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO channel_bindings VALUES(?,?,?)", a.ID, revision, string(body))
	return err
}

func bindingUnavailable(err error) bool {
	var f *failure
	return errors.As(err, &f) && f.Code == "unavailable"
}
