// Package delivery executes persisted, evidence-gated fast-forward plans.
// The trusted domain bridge supplies authorized sign-offs; candidate code has
// no receipt-writing API exposed over a network. Keep storage outside worktrees.
package delivery

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"time"

	"crew.local/runtime/control"
	"crew.local/runtime/domain"
)

type Plan struct {
	TargetCheckout   string `json:"target_checkout,omitempty"`
	Daily            bool   `json:"daily,omitempty"`
	DeveloperChannel string `json:"developer_channel,omitempty"`
	ReviewerChannel  string `json:"reviewer_channel,omitempty"`
	ID               string `json:"id"`
	Project          string `json:"project_id"`
	Task             string `json:"task_id"`
	Run              string `json:"execution_id"`
	Revision         int    `json:"revision"`
	Objective        string `json:"objective_version"`
	Criteria         string `json:"acceptance_criteria"`
	Developer        string `json:"developer_id"`
	Reviewer         string `json:"reviewer_id,omitempty"`
	Acceptor         string `json:"acceptor_id"`
	Workspace        string `json:"workspace"`
	Branch           string `json:"work_branch"`
	Target           string `json:"target_branch"`
	Before           string `json:"target_before"`
	Artifact         string `json:"artifact"`
}
type Receipt struct {
	Request   string `json:"request_id"`
	Seq       uint64 `json:"seq"`
	Plan      string `json:"plan_id"`
	Revision  int    `json:"revision"`
	Candidate string `json:"candidate"`
	Gate      string `json:"step"`
	Actor     string `json:"actor_id"`
	Passed    bool   `json:"passed"`
	Evidence  string `json:"evidence_file"`
	SHA256    string `json:"evidence_sha256"`
}
type State struct {
	Orders    map[string]Order   `json:"orders,omitempty"`
	Plan      Plan               `json:"plan"`
	Receipts  map[string]Receipt `json:"receipts"`
	Phase     string             `json:"phase"`
	Candidate string             `json:"candidate,omitempty"`
	Merged    string             `json:"merged,omitempty"`
}

var oid = regexp.MustCompile(`^(?:[0-9a-f]{40}|[0-9a-f]{64})$`)

func location(root, id string) (string, error) {
	if !filepath.IsAbs(root) || !control.ValidID(id) {
		return "", errors.New("invalid plan location")
	}
	return filepath.Join(root, id), nil
}
func git(ws string, input string, args ...string) (string, error) {
	out, err := gitOutput(ws, input, args...)
	return strings.TrimSpace(string(out)), err
}
func gitOutput(ws, input string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", append([]string{"-C", ws}, args...)...)
	cmd.Stdin = strings.NewReader(input)
	// Bind all commands to the selected worktree even when invoked by a Git hook.
	cmd.Env = []string{}
	for _, v := range os.Environ() {
		if !strings.HasPrefix(v, "GIT_") {
			cmd.Env = append(cmd.Env, v)
		}
	}
	return cmd.Output()
}
func Schedule(root string, p Plan) error {
	dir, err := location(root, p.ID)
	if err != nil {
		return err
	}
	if !control.ValidID(p.Project) || !control.ValidID(p.Task) || !control.ValidID(p.Run) || p.Revision < 1 || p.Objective == "" || p.Criteria == "" || p.Developer == "" || p.Acceptor == "" || !oid.MatchString(p.Before) || !filepath.IsAbs(p.Workspace) || !filepath.IsLocal(p.Artifact) || strings.HasPrefix(p.Artifact, "-") || p.Branch == p.Target {
		return errors.New("invalid delivery plan")
	}
	for _, b := range []string{p.Branch, p.Target} {
		actual, err := git(p.Workspace, "", "check-ref-format", "--branch", b)
		if err != nil || actual != b {
			return errors.New("invalid branch")
		}
	}
	return control.WithLock(dir, func() error {
		path := filepath.Join(dir, "state.json")
		var s State
		err := control.Read(path, &s)
		if err == nil {
			if !reflect.DeepEqual(s.Plan, p) {
				return errors.New("idempotency_conflict")
			}
			return nil
		}
		if !errors.Is(err, os.ErrNotExist) {
			return err
		}
		b, err := identify(p)
		if err != nil {
			return err
		}
		raw, err := json.Marshal(b)
		if err != nil {
			return err
		}
		if err = immutable(filepath.Join(dir, "binding.json"), raw); err != nil {
			return err
		}
		return control.Save(path, State{Plan: p, Receipts: map[string]Receipt{}, Phase: "waiting_work"})
	})
}
func Inspect(root, id string) (State, error) {
	var s State
	dir, err := location(root, id)
	if err == nil {
		err = control.Read(filepath.Join(dir, "state.json"), &s)
	}
	return s, err
}
func Receive(root string, r Receipt) error {
	dir, err := location(root, r.Plan)
	if err != nil {
		return err
	}
	return control.WithLock(dir, func() error {
		s, err := Inspect(root, r.Plan)
		if err != nil {
			return err
		}
		for _, v := range s.Receipts {
			if v.Request == r.Request {
				if v == r {
					return nil
				}
				return errors.New("idempotency_conflict")
			}
			if v.Seq == r.Seq {
				return errors.New("sequence_conflict")
			}
		}
		if !control.ValidID(r.Request) || r.Seq == 0 || r.Revision != s.Plan.Revision || !oid.MatchString(r.Candidate) || !filepath.IsAbs(r.Evidence) {
			return errors.New("invalid_receipt")
		}
		if _, ok := s.Receipts[r.Gate]; ok {
			return errors.New("step_revision_already_signed")
		}
		reviewer := s.Plan.Reviewer
		if reviewer == "" {
			reviewer = s.Plan.Developer
		}
		actors := map[string]string{"work": s.Plan.Developer, "review": reviewer, "acceptance": s.Plan.Acceptor, "verify_target": s.Plan.Acceptor}
		if actors[r.Gate] == "" || r.Actor != actors[r.Gate] {
			return errors.New("wrong_signer")
		}
		if r.Gate != "work" && (s.Candidate != r.Candidate || !s.Receipts["work"].Passed) {
			return errors.New("candidate_mismatch")
		}
		if r.Gate == "verify_target" && s.Merged != r.Candidate {
			return errors.New("merge_unconfirmed")
		}
		data, err := os.ReadFile(r.Evidence)
		if err != nil {
			return err
		}
		sum := sha256.Sum256(data)
		if hex.EncodeToString(sum[:]) != r.SHA256 {
			return errors.New("evidence_mismatch")
		}
		// Snapshot evidence into the private ledger, so later edits cannot replace it.
		path := filepath.Join(dir, "evidence-"+r.SHA256)
		if err = immutable(path, data); err != nil {
			return err
		}
		raw, err := json.Marshal(r)
		if err != nil {
			return err
		}
		if err = immutable(filepath.Join(dir, "signed-"+r.Gate+".json"), raw); err != nil {
			return err
		}
		if r.Gate == "work" {
			s.Candidate = r.Candidate
		}
		s.Receipts[r.Gate] = r
		return control.Save(filepath.Join(dir, "state.json"), s)
	})
}
func step(s *State, dir string, store *domain.Store, mergeExecution bool) string {
	p := s.Plan
	if _, err := verifyRepo(dir, p); err != nil {
		return "repository_identity_changed"
	}
	for _, g := range []string{"work", "acceptance", "review"} {
		if r, ok := s.Receipts[g]; ok && !r.Passed {
			return g + "_failed"
		}
	}
	work, ok := s.Receipts["work"]
	if !ok {
		return "waiting_work"
	}
	c := work.Candidate
	target := "refs/heads/" + p.Target
	branch := "refs/heads/" + p.Branch
	material, _ := json.Marshal(p)
	key := sha256.Sum256(material)
	marker := fmt.Sprintf("refs/crew/deliveries/%x", key)
	previous, _ := git(p.Workspace, "", "rev-parse", "--verify", marker)
	if p.TargetCheckout != "" {
		previous = s.Merged
	}
	if previous != "" {
		if err := verifySignoffs(dir, s); err != nil {
			return "evidence_unverified"
		}
		if previous != c {
			return "uncertain"
		}
		if _, err := git(p.Workspace, "", "merge-base", "--is-ancestor", c, target); err != nil {
			return "target_changed"
		}
		s.Merged = c
		if err := claim(s, dir, "verify_target", p.Acceptor, "", store); err != nil {
			return "order_unconfirmed"
		}
		if v, ok := s.Receipts["verify_target"]; ok {
			if v.Passed {
				return "completed"
			}
			return "verify_target_failed"
		}
		return "waiting_verify_target"
	}
	head, _ := git(p.Workspace, "", "symbolic-ref", "HEAD")
	current, _ := git(p.Workspace, "", "rev-parse", "HEAD")
	if head != branch || current != c {
		return "candidate_changed"
	}
	typ, err := git(p.Workspace, "", "cat-file", "-t", c+":"+filepath.ToSlash(p.Artifact))
	if err != nil || typ != "blob" {
		return "artifact_missing"
	}
	reviewer, channel := p.Reviewer, p.ReviewerChannel
	if reviewer == "" {
		reviewer = p.Developer
		channel = p.DeveloperChannel
	}
	if _, seen := s.Receipts["acceptance"]; !seen {
		if err := claim(s, dir, "acceptance", p.Acceptor, "", store); err != nil {
			return "order_unconfirmed"
		}
	}
	if _, seen := s.Receipts["review"]; !seen {
		if err := claim(s, dir, "review", reviewer, channel, store); err != nil {
			return "waiting_eligibility"
		}
	}
	if !s.Receipts["acceptance"].Passed || !s.Receipts["review"].Passed {
		return "waiting_signoffs"
	}
	if err := claim(s, dir, "merge", p.Developer, p.DeveloperChannel, store); err != nil {
		return "waiting_eligibility"
	}
	if p.Daily && !mergeExecution {
		switch s.Phase {
		case "project_material_blocked", "target_changed", "target_conflicted", "target_dirty", "target_operation_in_progress", "target_merge_pending", "target_checkout_changed", "target_checkout_unavailable", "non_fast_forward":
			return s.Phase
		}
		return "waiting_merge"
	}
	if p.TargetCheckout != "" {
		unmerged, err := gitOutput(p.TargetCheckout, "", "ls-files", "-u", "-z")
		if err != nil {
			return "target_checkout_unavailable"
		}
		if len(unmerged) > 0 {
			return "target_conflicted"
		}
	}
	before, err := git(p.Workspace, "", "rev-parse", "--verify", target)
	if err != nil || before != p.Before {
		return "target_changed"
	}
	if before == c {
		return "uncertain"
	}
	if _, err = git(p.Workspace, "", "merge-base", "--is-ancestor", before, c); err != nil {
		return "non_fast_forward"
	}
	if p.TargetCheckout == "" {
		trees, err := git(p.Workspace, "", "worktree", "list", "--porcelain")
		if err != nil {
			return "uncertain"
		}
		for _, line := range strings.Split(trees, "\n") {
			if line == "branch "+target {
				return "target_checked_out"
			}
		}
	}
	// Git commits candidate verification, target CAS and the plan marker together.
	tx := fmt.Sprintf("start\nverify %s %s\nupdate %s %s %s\ncreate %s %s\nprepare\ncommit\n", branch, c, target, c, before, marker, c)
	reason := "reconcile_required"
	apply := func(allow bool, files map[string]string) error {
		if err := allowedMaterials(p, c, allow, files); err != nil {
			reason = "project_material_blocked"
			return err
		}
		if p.TargetCheckout != "" {
			reason = mergeCheckout(dir, s)
		} else {
			reason = guardedUpdate(dir, s, tx)
		}
		if reason != "" {
			return errors.New(reason)
		}
		return nil
	}
	if store != nil {
		err = store.WithProjectGitPolicy(context.Background(), p.Project, apply)
	} else {
		err = apply(false, nil)
	}
	if err != nil {
		return reason
	}
	s.Merged = c
	return "waiting_verify_target"
}
func Advance(root, id string) (State, error) { return advance(root, id, false) }

// Merge runs the already signed local update on behalf of the admitted merge employee.
func Merge(root, id string) (State, error) { return advance(root, id, true) }
func advance(root, id string, mergeExecution bool) (State, error) {
	var s State
	dir, err := location(root, id)
	if err != nil {
		return s, err
	}
	err = control.WithLock(dir, func() error {
		var err error
		s, err = Inspect(root, id)
		if err != nil {
			return err
		}
		var store *domain.Store
		machine, err := os.ReadFile(filepath.Join(root, ".machine"))
		if err == nil {
			store, err = domain.Open(string(machine))
			if err != nil {
				return err
			}
			defer store.Close()
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		} else if s.Plan.DeveloperChannel != "" || s.Plan.ReviewerChannel != "" {
			return errors.New("authority_required")
		}
		old := s.Phase
		s.Phase = step(&s, dir, store, mergeExecution)
		if s.Phase == old {
			return nil
		}
		return control.Save(filepath.Join(dir, "state.json"), s)
	})
	return s, err
}
func Run(ctx context.Context, root, id string) error {
	for {
		s, err := Advance(root, id)
		if err != nil {
			return err
		}
		switch s.Phase {
		case "waiting_work", "waiting_signoffs", "waiting_verify_target", "waiting_eligibility":
		default:
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(300 * time.Millisecond):
		}
	}
}
