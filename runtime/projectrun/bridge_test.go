//go:build linux || darwin

package projectrun

import (
	"bufio"
	"bytes"
	"context"
	"crew.local/runtime/internal/projectdata"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"crew.local/runtime/delivery"
	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
)

const liveCodexTestModel = "gpt-6.2-sol"

func TestDispatchReopenAndReadBoundProduct(t *testing.T) {
	testProjectRun(t, false, "", false)
}
func TestProjectHandbackCommandAndReopen(t *testing.T) {
	t.Setenv("CODEX_HOME", t.TempDir())
	testProjectRun(t, false, "handback", false)
}
func TestRunningHostConsumesPendingHandbackAfterDesktopExit(t *testing.T) {
	t.Setenv("CODEX_HOME", t.TempDir())
	testProjectRun(t, false, "handback_running", false)
}
func TestGitWorkBindsCommittedCandidate(t *testing.T) { testProjectRun(t, true, "", false) }
func TestUserAcceptance(t *testing.T) {
	for _, outcome := range []string{"passed", "failed"} {
		t.Run(outcome, func(t *testing.T) { testProjectRun(t, false, outcome, false) })
	}
}
func TestConfirmedQuotaLifecycle(t *testing.T) {
	for _, mode := range []string{"quota_wait", "quota_auto", "quota_return"} {
		t.Run(mode, func(t *testing.T) { t.Parallel(); testProjectRun(t, false, mode, false) })
	}
}
func TestLiveControllerTurns(t *testing.T) {
	if os.Getenv("CREW_VERIFY_CONTROLLER_TURNS") != "1" {
		t.Skip("opt-in live Codex management conversation")
	}
	testProjectRun(t, false, "", true)
}
func testProjectRun(t *testing.T, gitWork bool, outcome string, controllerOnly bool) {
	t.Helper()
	ctx := context.Background()
	dir := t.TempDir()
	dailyGit := strings.HasPrefix(outcome, "daily_git")
	if d := os.Getenv("CREW_GIT_EXIT_TEST_DIR"); dailyGit && d != "" {
		dir = d
	}
	live := dailyGit && os.Getenv("CREW_VERIFY_LIVE_GIT") == "1" || controllerOnly || outcome == "" && !gitWork && os.Getenv("CREW_VERIFY_LIVE_PROJECTRUN") == "1"
	if live {
		cwd, err := os.Getwd()
		if err != nil {
			t.Fatal(err)
		}
		dir, err = os.MkdirTemp(filepath.Join(filepath.Dir(cwd), ".local"), "live-project-")
		if err != nil {
			t.Fatal(err)
		}
	}
	machine := filepath.Join(dir, "machine")
	worker := filepath.Join(dir, "crew-runtime")
	build := exec.Command("go", "build", "-o", worker, "../cmd/crew-runtime")
	if b, err := build.CombinedOutput(); err != nil {
		t.Fatal(string(b), err)
	}
	native := filepath.Join(dir, "fixture-cli")
	model := "fixture-model"
	script := `#!/bin/sh
if [ "$1" = --version ]; then echo fixture-1; exit; fi
if [ "$1" = app-server ]; then
  checker="$(dirname "$0")/quota-account.py"
  [ -f "$checker" ] || exit 1
  exec python3 "$checker" "$0"
fi
while [ "$1" != -o ]; do shift; done
run=$(basename "$(dirname "$2")")
cat > "$(dirname "$2")/received-prompt"
case "$run" in
  revised-work)
    grep -Fq '"content":"PROJECT_RUN_OK"' "$(dirname "$2")/received-prompt" &&
    grep -Fq 'Include the missing review date' "$(dirname "$2")/received-prompt" || exit 1
    printf 'CORRECTED_WITH_DATE' > "$2";;
  revised-check)
    grep -Fq '"content":"CORRECTED_WITH_DATE"' "$(dirname "$2")/received-prompt" || exit 1
    printf 'candidate inspected' > "$2";;
  *) printf PROJECT_RUN_OK > "$2";;
esac
printf '{"type":"thread.started","thread_id":"native-%s"}\n' "$run"
printf '%s\n' '{"type":"turn.completed"}'
`
	if outcome == "duty_change" {
		script = strings.Replace(script, `printf '%s\n' '{"type":"turn.completed"}'`, `if [ "$run" = run-work ]; then
 while [ ! -f finish-current ]; do sleep 0.03; done
fi
printf '%s\n' '{"type":"turn.completed"}'`, 1)
	}
	if strings.HasPrefix(outcome, "quota_") {
		script = strings.Replace(script, "then echo fixture-1", `then
  if [ "$(basename "$0")" = fixture-alt ] && [ -e "$(dirname "$0")/hold-alternate" ]; then
    while [ -e "$(dirname "$0")/hold-alternate" ]; do sleep 0.02; done
  fi
  echo fixture-1`, 1)
		account := `import sys,json,pathlib
root=pathlib.Path(sys.argv[1]).parent
for line in sys.stdin:
 m=json.loads(line)
 if "id" not in m: continue
 values={"initialize":{"userAgent":"fixture"},"account/read":{"account":{"type":"chatgpt"}},"account/rateLimits/read":{"ordinaryUsageAllowed":((root/"available").exists() or sys.argv[1].endswith("fixture-alt")),"rateLimits":{"planType":"fixture"}}}
 print(json.dumps({"id":m["id"],"result":values.get(m["method"],{})}),flush=True)
`
		if err := os.WriteFile(filepath.Join(dir, "quota-account.py"), []byte(account), 0600); err != nil {
			t.Fatal(err)
		}
		script = strings.Replace(script, `case "$run" in`, `if [ "$run" = run-work ]; then
  printf '%s\n' '{"type":"thread.started","thread_id":"native-original"}' '{"type":"turn.failed","error":{"code":"usage_limit_reached"}}'
  exit 1
fi
case "$run" in`, 1)
	}
	if outcome == "handback_running" {
		script = `#!/bin/sh
if [ "$1" = --version ]; then echo fixture-1; exit; fi
if [ "$1" = app-server ]; then exit 1; fi
while [ "$1" != -o ]; do shift; done
printf '%s\n' '{"type":"thread.started","thread_id":"native-run-work"}'
while [ ! -f "$(dirname "$0")/finish-handback" ]; do sleep 0.05; done
printf PROJECT_RUN_OK > "$2"
python3 - <<'NATIVE'
import os,pathlib,json
history=pathlib.Path(os.environ['CODEX_HOME'])/'sessions/2026/01/02'
history.mkdir(parents=True,exist_ok=True)
events=[{"type":"session_meta","payload":{"id":"native-run-work","cwd":os.getcwd()}},{"type":"event_msg","payload":{"type":"task_complete","last_agent_message":"PROJECT_RUN_OK"}}]
(history/'rollout-1-native-run-work.jsonl').write_text("".join(json.dumps(x)+"\n" for x in events))
NATIVE
printf '%s\n' '{"type":"turn.completed"}'
`
	}
	if dailyGit {
		script = dailyGitCLI
	} else if gitWork {
		script = strings.Replace(script, "while [", "printf 'committed output' > product.txt && git add product.txt && git -c user.name=Fixture -c user.email=fixture@invalid commit -qm candidate || exit 1\nwhile [", 1)
	}
	if outcome == "stop_pair" {
		script = stopPairCLI
	}
	if err := os.WriteFile(native, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	providerKind, providerProgram := "", ""
	if strings.HasPrefix(outcome, "quota_provider_") {
		providerKind = strings.TrimPrefix(outcome, "quota_provider_")
		providerProgram = providerQuotaFixture(t, providerKind)
	}
	route := domain.VerifiedRoute{ProviderScope: "os-profile:native-default", ExecutablePath: native, ExecutableVersion: "fixture-1", Fingerprint: fmt.Sprintf("%x", sha256.Sum256([]byte(script)))}
	scope, err := execution.NativeProfileScope("codex", native, route.Fingerprint)
	if err != nil {
		t.Fatal(err)
	}
	route.ProviderScope = scope
	if live {
		var err error
		native, err = exec.LookPath("codex")
		if err != nil {
			t.Fatal(err)
		}
		model = liveCodexTestModel
	}
	verify := func(ctx context.Context, q domain.ChannelProbeRequest) (domain.ChannelProbeResult, error) {
		isProvider := providerKind != "" && q.ChannelID == "channel-alternate"
		if !live && !isProvider {
			verified := route
			if q.ChannelID == "channel-alternate" {
				verified.ExecutablePath = filepath.Join(dir, "fixture-alt")
				var err error
				verified.ProviderScope, err = execution.NativeProfileScope("codex", verified.ExecutablePath, verified.Fingerprint)
				if err != nil {
					return domain.ChannelProbeResult{}, err
				}
			}
			return domain.ChannelProbeResult{Connection: "verified", AuthMethod: "fixture", Models: []string{model}, Route: &verified}, nil
		}
		program := native
		if isProvider {
			program = providerProgram
		}
		out, err := execution.ProbeChannel(ctx, execution.Channel{ID: q.ChannelID, AppID: q.AppID, Kind: q.Kind, CredentialRef: q.CredentialRef, Executable: program})
		if err != nil {
			return domain.ChannelProbeResult{}, err
		}
		p := out.Installation
		if p == nil {
			return domain.ChannelProbeResult{}, fmt.Errorf("missing verified installation")
		}
		return domain.ChannelProbeResult{Connection: out.Connection, AuthMethod: out.AuthMethod, Models: out.Models, Route: &domain.VerifiedRoute{ProviderScope: p.ProviderScope, ExecutablePath: p.Path, ExecutableVersion: p.Version, Fingerprint: p.Fingerprint}}, nil
	}
	s, err := domain.OpenWithVerifier(machine, verify)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	type obj = map[string]any
	fixture := func(file, id string) obj {
		b, err := os.ReadFile("../../contracts/examples/" + file + ".jsonl")
		if err != nil {
			t.Fatal(err)
		}
		scan := bufio.NewScanner(bytes.NewReader(b))
		for scan.Scan() {
			var m obj
			if json.Unmarshal(scan.Bytes(), &m) == nil && m["kind"] == "request" && m["request_id"] == id {
				return m
			}
		}
		t.Fatalf("no request %s", id)
		return nil
	}
	call := func(m obj) {
		t.Helper()
		raw, _ := json.Marshal(m)
		out, err := s.Call(ctx, raw)
		if err != nil || !bytes.Contains(out, []byte(`"ok":true`)) {
			t.Fatal(string(out), err)
		}
	}
	for _, id := range []string{"connect-main", "make-controller", "create-daily", "hire-coordinator"} {
		m := fixture("onboarding", id)
		data := m["data"].(obj)
		if id == "connect-main" {
			data["credential_ref"] = "os-profile:native-default"
		}
		if c, ok := data["config"].(obj); ok {
			c["model"] = model
			c["duty_prompt"] = "Return only the requested marker."
			if dailyGit {
				c["duty_prompt"] = "Perform only the assigned step for this local cafe product."
			}
		}
		call(m)
	}
	if controllerOnly {
		verifyControllerTurns(t, ctx, s, dir, worker)
		t.Log(dir)
		return
	}
	v, err := projectdata.View(ctx, s, "project-daily")
	if err != nil {
		t.Fatal(err)
	}
	ws := filepath.Join(filepath.Dir(v.Project.Material), "中文 工作区")
	if err := os.Mkdir(ws, 0700); err != nil {
		t.Fatal(err)
	}
	owner := "employee-coordinator"
	if gitWork || outcome == "" {
		owner = "employee-dev"
		hire := fixture("onboarding", "hire-developer")
		cfg := hire["data"].(obj)["config"].(obj)
		cfg["channel_id"], cfg["harness"], cfg["model"] = "channel-local", "codex", model
		call(hire)
	}
	if gitWork && !dailyGit {
		repo := filepath.Join(dir, "source")
		git := func(args ...string) string {
			t.Helper()
			c := exec.Command("git", args...)
			o, err := c.CombinedOutput()
			if err != nil {
				t.Fatal(string(o), err)
			}
			return strings.TrimSpace(string(o))
		}
		git("init", "-q", "-b", "main", repo)
		git("-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid", "commit", "-qm", "base", "--allow-empty")
		before := git("-C", repo, "rev-parse", "HEAD")
		git("-C", repo, "worktree", "add", "-qb", "work", ws)
		p := delivery.Plan{ID: "run-work", Run: "run-work", Project: "project-daily", Task: "task-doc", Objective: "goal-doc@1", Revision: 1, Criteria: "inspect committed output", Developer: owner, DeveloperChannel: "channel-local", Acceptor: "employee-controller", Workspace: ws, Branch: "work", Target: "main", Before: before, Artifact: "product.txt"}
		if err := PrepareDelivery(machine, worker, p); err != nil {
			t.Fatal(err)
		}
	}
	var dispatch json.RawMessage
	b, err := os.ReadFile("../../contracts/examples/fixed.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range bytes.Split(b, []byte("\n")) {
		var m obj
		if json.Unmarshal(line, &m) != nil || m["kind"] != "request" {
			continue
		}
		data := m["data"].(obj)
		data["project_id"] = "project-daily"
		switch m["op"] {
		case "goal.record":
			call(m)
		case "task.plan":
			task := data["task"].(obj)
			if outcome != "" && !dailyGit {
				task["steps"] = task["steps"].([]any)[:2]
			}
			task["project_id"] = "project-daily"
			task["employee_id"] = owner
			task["instructions"] = "Reply exactly PROJECT_RUN_OK. Do not use tools."
			w := task["workspace"].(obj)
			w["root"] = ws
			w["branch"] = nil
			w["target_branch"] = nil
			if gitWork {
				w["branch"] = "work"
				w["target_branch"] = "main"
			}
			if dailyGit {
				task["instructions"] = "Create welcome.txt containing exactly Welcome to our local cafe. Commit this product in the assigned worktree."
				task["acceptance"] = []string{"welcome.txt contains exactly Welcome to our local cafe."}
				repo := filepath.Dir(v.Project.Material)
				_, err := gitLocal(ctx, repo, "init", "-q", "-b", "main")
				if err != nil {
					t.Fatal(err)
				}
				if _, err = gitLocal(ctx, repo, "-c", "user.name=Cafe", "-c", "user.email=cafe@local.invalid", "commit", "--allow-empty", "-qm", "Initial menu"); err != nil {
					t.Fatal(err)
				}
				targetBranch := "main"
				if !strings.HasPrefix(outcome, "daily_git_main") {
					targetBranch = "delivery"
					if _, err = gitLocal(ctx, repo, "branch", "delivery"); err != nil {
						t.Fatal(err)
					}
				}
				opts := GitTaskOptions{RepoRoot: repo, TargetBranch: targetBranch, ArtifactPath: "welcome.txt", AcceptorID: "employee-coordinator"}
				if outcome == "daily_git_review" {
					opts.ReviewerID = "employee-coordinator"
				}
				var reviewer any
				if opts.ReviewerID != "" {
					reviewer = opts.ReviewerID
				}
				call(obj{"version": "crew.v1", "kind": "request", "request_id": "configure-git", "op": "project.delivery.configure", "data": obj{"project_id": "project-daily", "expected_revision": 0, "delivery": obj{"revision": 1, "target_branch": targetBranch, "reviewer_id": reviewer, "acceptance": []string{"welcome.txt contains exactly Welcome to our local cafe."}}}})
				w["target_branch"] = targetBranch
				task["git_delivery"] = obj{"project_revision": 1, "reviewer_id": reviewer, "acceptor_id": opts.AcceptorID, "artifact_path": opts.ArtifactPath, "repository_root": opts.RepoRoot}

				raw, _ := json.Marshal(m)
				out, err := PlanGitTask(ctx, s, machine, raw, opts)
				if err != nil || !bytes.Contains(out, []byte(`"ok":true`)) {
					t.Fatal(string(out), err)
				}
			} else {
				call(m)
			}
		case "execution.dispatch":
			if data["step"].(obj)["id"] == "step-work" {
				data["employee_id"] = owner
				dispatch, _ = json.Marshal(m)
			}
		}
		if len(dispatch) > 0 {
			break
		}
	}
	if outcome == "stop_pair" {
		hire := fixture("onboarding", "hire-developer")
		cfg := hire["data"].(obj)["config"].(obj)
		cfg["channel_id"] = "channel-local"
		cfg["harness"] = "codex"
		cfg["model"] = model
		call(hire)
		plan := fixture("fixed", "plan")
		plan["request_id"] = "plan-b"
		data := plan["data"].(obj)
		data["project_id"] = "project-daily"
		task := data["task"].(obj)
		task["id"] = "task-b"
		task["project_id"] = "project-daily"
		task["employee_id"] = "employee-dev"
		task["workspace"] = obj{"id": "ws-b", "root": ws, "branch": nil, "target_branch": nil}
		call(plan)
		exerciseStopPair(t, ctx, s, machine, worker, ws, dispatch)
		return
	}
	if outcome == "quota_auto" || outcome == "quota_return" || providerKind != "" {
		if err := os.WriteFile(filepath.Join(dir, "fixture-alt"), []byte(script), 0700); err != nil {
			t.Fatal(err)
		}
		channel := fixture("onboarding", "connect-main")
		channel["request_id"] = "connect-alt"
		cd := channel["data"].(obj)
		cd["channel_id"] = "channel-alternate"
		cd["credential_ref"] = "os-profile:native-default"
		if providerKind != "" {
			cd["kind"] = providerKind
			cd["credential_ref"] = "codex-provider:" + providerKind
		}
		call(channel)
		hire := fixture("onboarding", "hire-coordinator")
		hire["request_id"] = "hire-alt"
		hd := hire["data"].(obj)
		hd["employee_id"] = "employee-alternate"
		hd["name"] = "Alternate"
		cfg := hd["config"].(obj)
		cfg["channel_id"] = "channel-alternate"
		cfg["model"] = model
		call(hire)
		plan := fixture("fixed", "plan")
		plan["request_id"] = "plan-warmup"
		pd := plan["data"].(obj)
		pd["project_id"] = "project-daily"
		task := pd["task"].(obj)
		task["steps"] = task["steps"].([]any)[:2]
		task["id"] = "task-warmup"
		task["project_id"] = "project-daily"
		task["employee_id"] = "employee-alternate"
		task["workspace"] = obj{"id": "ws-warmup", "root": ws, "branch": nil, "target_branch": nil}
		call(plan)
		var alt obj
		json.Unmarshal(dispatch, &alt)
		alt["request_id"] = "dispatch-warmup"
		ad := alt["data"].(obj)
		ad["execution_id"] = "warmup"
		ad["task_id"] = "task-warmup"
		ad["employee_id"] = "employee-alternate"
		ar, _ := json.Marshal(alt)
		resp, e := Dispatch(ctx, s, machine, worker, ar)
		if e != nil || !bytes.Contains(resp, []byte(`"ok":true`)) {
			t.Fatal(string(resp), e)
		}
		deadline := time.Now().Add(10 * time.Second)
		for {
			var page struct {
				Events []struct {
					Event string
					Data  struct {
						Channel string `json:"channel_id"`
						Status  string
					}
				}
			}
			if err := projectdata.Read(ctx, s, "events.read", obj{"project_id": "project-daily", "after_seq": 0, "limit": 100}, &page); err != nil {
				t.Fatal(err)
			}
			found := false
			for _, ev := range page.Events {
				if ev.Event == "resource.observed" && ev.Data.Channel == "channel-alternate" && ev.Data.Status == "available" {
					found = true
				}
			}
			if found {
				break
			}
			if time.Now().After(deadline) {
				snap, readErr := execution.Observe(rootFor(machine, "project-daily"), "warmup", nil)
				observation, probeErr := execution.ObserveQuota(ctx, snap)
				t.Fatalf("alternate quota absent: state=%s failure=%s observation=%+v read=%v probe=%v", snap.State, snap.FailureCode, observation, readErr, probeErr)
			}
			time.Sleep(40 * time.Millisecond)
		}
	}
	if outcome == "stop_prelaunch" {
		paused := filepath.Join(dir, "queued-worker")
		if err := os.WriteFile(paused, []byte("#!/bin/sh\nexit 0\n"), 0700); err != nil {
			t.Fatal(err)
		}
		out, err := Dispatch(ctx, s, machine, paused, dispatch)
		if err != nil || !bytes.Contains(out, []byte(`"ok":true`)) {
			t.Fatal(string(out), err)
		}
		stop := json.RawMessage(`{"version":"crew.v1","kind":"request","request_id":"stop-now","op":"execution.stop","data":{"project_id":"project-daily","execution_id":"run-work"}}`)
		out, err = s.Call(ctx, stop)
		if err != nil || !bytes.Contains(out, []byte(`"ok":true`)) {
			t.Fatal(string(out), err)
		}
		root := rootFor(machine, "project-daily")
		if output, err := exec.Command(worker, "host", root, "run-work").CombinedOutput(); err != nil {
			t.Fatal(string(output), err)
		}
		out, err = Stop(ctx, s, machine, stop)
		if err != nil || !bytes.Contains(out, []byte(`"ok":true`)) {
			t.Fatal(string(out), err)
		}
		s.Close()
		s, err = domain.Open(machine)
		if err != nil {
			t.Fatal(err)
		}
		snap, err := execution.Observe(root, "run-work", nil)
		if err != nil || snap.State != "stopped_before_launch" || snap.Session != "" {
			t.Fatal(snap.State, err)
		}
		for _, ev := range snap.Events {
			if ev.Type == "upstream_started" || ev.Type == "failed" {
				t.Fatal(ev)
			}
		}
		v, err := projectdata.View(ctx, s, "project-daily")
		if err != nil || len(v.Executions) != 1 || v.Executions[0].State != "stopped" {
			t.Fatal(v, err)
		}
		return
	}
	out, err := Dispatch(ctx, s, machine, worker, dispatch)
	if err != nil || !bytes.Contains(out, []byte(`"ok":true`)) {
		t.Fatal(string(out), err)
	}
	if outcome == "duty_change" {
		exerciseDutyChange(t, ctx, s, machine, worker, ws, dispatch)
		return
	}
	if dailyGit {
		verifyDailyGit(t, ctx, s, machine, filepath.Dir(v.Project.Material), outcome)
		return
	}
	if outcome == "handback_running" {
		project := "project-daily"
		run := "run-work"
		session := "session-" + key(project+"/"+run)
		deadline := time.Now().Add(15 * time.Second)
		for {
			owner, e := s.SessionOwner(ctx, project, session)
			if e == nil && owner.Owner == "automation" {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal(owner, e)
			}
			time.Sleep(30 * time.Millisecond)
		}
		command := func(id, op string, epoch int) json.RawMessage {
			b, _ := json.Marshal(obj{"version": "crew.v1", "kind": "request", "request_id": id, "op": op, "data": obj{"project_id": project, "session_id": session, "expected_epoch": epoch}})
			return b
		}
		if b, e := s.Call(ctx, command("take-running", "session.takeover", 1)); e != nil || !bytes.Contains(b, []byte(`"ok":true`)) {
			t.Fatal(string(b), e)
		}
		if b, e := Handback(ctx, s, machine, command("return-running", "session.handback", 2)); e != nil || !bytes.Contains(b, []byte(`"ok":true`)) {
			t.Fatal(string(b), e)
		}
		owner, e := s.SessionOwner(ctx, project, session)
		if e != nil || owner.Owner != "reconciling" {
			t.Fatal(owner, e)
		}
		if err := s.Close(); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "finish-handback"), nil, 0600); err != nil {
			t.Fatal(err)
		}
		// Observe only host-owned receipts until the independent host settles.
		for {
			receipts, _ := filepath.Glob(filepath.Join(rootFor(machine, project), run, "handback-*.json"))
			if len(receipts) == 2 {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("independent host did not consume handback")
			}
			time.Sleep(30 * time.Millisecond)
		}
		s, e = domain.Open(machine)
		if e != nil {
			t.Fatal(e)
		}
		defer s.Close()
		for {
			owner, e = s.SessionOwner(ctx, project, session)
			if e == nil && owner.Owner == "automation" && owner.Epoch == 4 {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal(owner, e)
			}
			time.Sleep(30 * time.Millisecond)
		}
		return
	}
	if strings.HasPrefix(outcome, "quota_") {
		exerciseQuotaWait(t, ctx, s, machine, worker, dir, outcome)
		return
	}
	_ = s.Close()
	time.Sleep(200 * time.Millisecond)
	s, err = domain.Open(machine)
	if err != nil {
		t.Fatal(err)
	}

	run := "run-work"
	deadline := time.Now().Add(4 * time.Minute)
	var answer []byte
	for time.Now().Before(deadline) {
		answer, err = ReadArtifact(ctx, s, "project-daily", run, "reply")
		if err == nil {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if strings.TrimSpace(string(answer)) != "PROJECT_RUN_OK" {
		snap, _ := execution.Observe(rootFor(machine, "project-daily"), run, nil)
		t.Fatalf("read %q err=%v state=%+v", answer, err, snap)
	}
	// Read the committed work fact before any GUI recovery or duplicate dispatch.
	var vAfter struct {
		Tasks      []struct{ Steps []struct{ ID, State string } }
		Executions []struct{ ID, State string }
	}
	for {
		if err = projectdata.Read(ctx, s, "project.read", map[string]string{"project_id": "project-daily"}, &vAfter); err != nil {
			t.Fatal(err)
		}
		if len(vAfter.Tasks) == 1 && vAfter.Tasks[0].Steps[0].State == "succeeded" && len(vAfter.Executions) == 1 && vAfter.Executions[0].State == "exited" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("detached facts missing: %+v", vAfter)
		}
		time.Sleep(100 * time.Millisecond)
	}
	if outcome == "handback" {
		project := "project-daily"
		session := "session-" + key(project+"/"+run)
		cmd := func(id, op string, epoch int) json.RawMessage {
			b, _ := json.Marshal(obj{"version": "crew.v1", "kind": "request", "request_id": id, "op": op, "data": obj{"project_id": project, "session_id": session, "expected_epoch": epoch}})
			return b
		}
		if out, e := s.Call(ctx, cmd("take", "session.takeover", 1)); e != nil || !bytes.Contains(out, []byte(`"ok":true`)) {
			t.Fatal(string(out), e)
		}
		request := cmd("return", "session.handback", 2)
		if out, e := Handback(ctx, s, machine, request); e != nil || !bytes.Contains(out, []byte(`"ok":true`)) {
			t.Fatal(string(out), e)
		}
		verify := func(owner string, epoch int64, facts int) {
			t.Helper()
			o, e := s.SessionOwner(ctx, project, session)
			if e != nil || o.Owner != owner || o.Epoch != epoch {
				t.Fatal(o, e)
			}
			files, _ := filepath.Glob(filepath.Join(rootFor(machine, project), run, "handback-*.json"))
			if len(files) != facts {
				t.Fatal("unexpected receipt count", len(files), facts)
			}
		}
		verify("reconciling", 3, 1)
		if err := Recover(ctx, s, machine, worker, project); err != nil {
			t.Fatal(err)
		}
		verify("reconciling", 3, 1)
		history := filepath.Join(os.Getenv("CODEX_HOME"), "sessions", "2026", "01", "02")
		if err := os.MkdirAll(history, 0700); err != nil {
			t.Fatal(err)
		}
		meta, _ := json.Marshal(obj{"type": "session_meta", "payload": obj{"id": "native-run-work", "cwd": ws}})
		log := append(meta, []byte("\n"+`{"type":"event_msg","payload":{"type":"task_complete","last_agent_message":"PROJECT_RUN_OK"}}`+"\n")...)
		if err := os.WriteFile(filepath.Join(history, "rollout-1-native-run-work.jsonl"), log, 0600); err != nil {
			t.Fatal(err)
		}
		if err := s.Close(); err != nil {
			t.Fatal(err)
		}
		s, err = domain.Open(machine)
		if err != nil {
			t.Fatal(err)
		}
		defer s.Close()
		if err := Recover(ctx, s, machine, worker, project); err != nil {
			t.Fatal(err)
		}
		verify("automation", 4, 2)
		if _, err := Handback(ctx, s, machine, request); err != nil {
			t.Fatal(err)
		}
		verify("automation", 4, 2)
		for _, command := range []json.RawMessage{cmd("take-again", "session.takeover", 4), cmd("new-return", "session.handback", 5)} {
			out, e := s.Call(ctx, command)
			if e != nil || !bytes.Contains(out, []byte(`"ok":true`)) {
				t.Fatal(string(out), e)
			}
		}
		if _, e := Handback(ctx, s, machine, request); e != nil {
			t.Fatal(e)
		}
		if e := consumeSessionHandback(ctx, s, rootFor(machine, project), project, session, "different-execution", ""); e != nil {
			t.Fatal(e)
		}
		verify("reconciling", 6, 2)
		if e := Recover(ctx, s, machine, worker, project); e != nil {
			t.Fatal(e)
		}
		verify("automation", 7, 3)
		return
	}
	if _, err = Dispatch(ctx, s, machine, worker, dispatch); err != nil {
		t.Fatal(err)
	}
	if err = Recover(ctx, s, machine, worker, "project-daily"); err != nil {
		t.Fatal(err)
	}
	if gitWork {
		product, err := ReadArtifact(ctx, s, "project-daily", run, "candidate")
		if err != nil || string(product) != "committed output" {
			t.Fatal(string(product), err)
		}
		ledger, err := delivery.Inspect(deliveryRoot(machine, "project-daily"), run)
		if err != nil || !ledger.Receipts["work"].Passed {
			t.Fatal(ledger, err)
		}
	}
	if _, err = ReadArtifact(ctx, s, "project-daily", run, "../../outside"); err == nil {
		t.Fatal("unregistered artifact read")
	}
	snap, err := execution.Observe(rootFor(machine, "project-daily"), run, nil)
	if err != nil {
		t.Fatal(err)
	}
	starts := 0
	for _, e := range snap.Events {
		if e.Type == "upstream_started" && e.Source == "host" {
			starts++
		}
	}
	if starts != 1 {
		t.Fatal("native starts", starts)
	}
	if outcome != "" {
		m := fixture("fixed", "start-acceptance")
		d := m["data"].(obj)
		d["project_id"] = "project-daily"
		d["employee_id"] = "employee-coordinator"
		d["execution_id"] = "accept-run"
		raw, _ := json.Marshal(m)
		reply, err := Dispatch(ctx, s, machine, worker, raw)
		if err != nil || !bytes.Contains(reply, []byte(`"ok":true`)) {
			t.Fatal(string(reply), err)
		}
		var accept execution.Snapshot
		for limit := time.Now().Add(8 * time.Second); time.Now().Before(limit); time.Sleep(40 * time.Millisecond) {
			accept, err = execution.Observe(rootFor(machine, "project-daily"), "accept-run", nil)
			if err == nil && accept.State == "delivered" {
				if err = Sync(ctx, s, rootFor(machine, "project-daily"), "accept-run"); err != nil {
					t.Fatal(err)
				}
				break
			}
		}
		if accept.State != "delivered" {
			t.Fatal(accept.State, accept.FailureCode, err)
		}
		a, err := s.Artifact(ctx, "project-daily", run, "reply")
		if err != nil {
			t.Fatal(err)
		}
		decision := AcceptanceDecision{DecisionID: "sign-example", ProjectID: "project-daily", ExecutionID: "accept-run", ObjectiveID: "goal-doc", ObjectiveRevision: 1, StepID: "step-acceptance", StepRevision: 1, CandidateExecutionID: run, ArtifactID: "reply", Locator: a.Locator, Version: a.Version, Outcome: outcome, UserRef: "desktop:manual-check", Evidence: "User inspected the displayed candidate against the agreed marker.", CheckedAt: time.Now().UTC()}
		st, err := currentAcceptance(ctx, s, decision, "task-doc")
		if err != nil || st.State != "claimed" {
			t.Fatalf("model reply signed an acceptance: %s %v", st.State, err)
		}
		for _, mutate := range []func(*AcceptanceDecision){func(d *AcceptanceDecision) { d.Version = "wrong" }, func(d *AcceptanceDecision) { d.StepRevision++ }, func(d *AcceptanceDecision) { d.ObjectiveRevision++ }, func(d *AcceptanceDecision) { d.Evidence = "" }, func(d *AcceptanceDecision) { d.ExecutionID = run }} {
			bad := decision
			mutate(&bad)
			if RecordAcceptance(ctx, s, machine, bad) == nil {
				t.Fatal("invalid user decision was admitted")
			}
		}
		if outcome == "failed" {
			decision.Evidence = "Include the missing review date"
		}
		for i := 0; i < 2; i++ {
			if err = RecordAcceptance(ctx, s, machine, decision); err != nil {
				t.Fatal(err)
			}
		}
		var v struct{ Tasks []struct{ State string } }
		if err = projectdata.Read(ctx, s, "project.read", map[string]string{"project_id": "project-daily"}, &v); err != nil {
			t.Fatal(err)
		}
		want := "completed"
		if outcome == "failed" {
			want = "running"
		}
		if len(v.Tasks) != 1 || v.Tasks[0].State != want {
			t.Fatal(v)
		}
		if outcome == "failed" {
			verifyRework(t, ctx, s, machine, worker, dispatch, decision)
		}
		decision.Outcome = map[string]string{"failed": "passed", "passed": "failed"}[outcome]
		if RecordAcceptance(ctx, s, machine, decision) == nil {
			t.Fatal("conflicting replay accepted")
		}
	}
	if live {
		receipt, _ := json.MarshalIndent(snap, "", "  ")
		path := filepath.Join(dir, "receipt.json")
		if err := os.WriteFile(path, receipt, 0600); err != nil {
			t.Fatal(err)
		}
		t.Log(path)
	}
}

// Run the configured controller through the same detached ChatID/ResumeSession interface
// used for a management conversation, using only its stored employee and native route.
func verifyControllerTurns(t *testing.T, ctx context.Context, s *domain.Store, dir, worker string) {
	t.Helper()
	var view struct {
		Employees []struct {
			ID     string
			Config struct {
				Model, Harness string
				Channel        string `json:"channel_id"`
				Duty           string `json:"duty_prompt"`
			}
		}
	}
	if err := projectdata.Read(ctx, s, "workspace.read", map[string]any{}, &view); err != nil {
		t.Fatal(err)
	}
	var r execution.Request
	for _, employee := range view.Employees {
		if employee.ID == "employee-controller" {
			c := employee.Config
			r = execution.Request{ChatID: employee.ID, Model: c.Model, Harness: c.Harness, ChannelID: c.Channel, DutyPrompt: c.Duty, RunnerID: "desktop-local", Workspace: filepath.Join(dir, "controller-workspace")}
		}
	}
	if r.ChatID == "" || r.Model != liveCodexTestModel {
		t.Fatal("controller configuration not resolved")
	}
	if err := os.Mkdir(r.Workspace, 0700); err != nil {
		t.Fatal(err)
	}
	b, err := s.ChannelBinding(ctx, r.ChannelID)
	if err != nil {
		t.Fatal(err)
	}
	r, err = execution.ApplyBinding(r, b)
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(dir, "controller-runs")
	for i, prompt := range []string{"Remember the token CAFE_PLANET_42. Reply exactly READY.", "Reply only with the token I asked you to remember in the previous turn."} {
		r.Run = fmt.Sprintf("turn-%d", i+1)
		r.Prompt = prompt
		if err = execution.Start(root, worker, r); err != nil {
			t.Fatal(err)
		}
		deadline := time.Now().Add(4 * time.Minute)
		for {
			snap, err := execution.Observe(root, r.Run, nil)
			if err != nil {
				t.Fatal(err)
			}
			if snap.State == "delivered" {
				body, err := os.ReadFile(snap.Artifact)
				want := []string{"READY", "CAFE_PLANET_42"}[i]
				if err != nil || strings.TrimSpace(string(body)) != want || snap.Session == "" || (i > 0 && snap.Session != r.ResumeSession) {
					t.Fatalf("controller turn %d: session or reply mismatch, response=%q err=%v", i+1, body, err)
				}
				r.ResumeSession = snap.Session
				break
			}
			if snap.State == "failed" || time.Now().After(deadline) {
				t.Fatalf("controller turn %d: %s %s", i+1, snap.State, snap.FailureCode)
			}
			time.Sleep(200 * time.Millisecond)
		}
	}
	t.Logf("controller=%s model=%s channel_revision=%d native_session=%s", r.ChatID, r.Model, r.ChannelRevision, r.ResumeSession)
}

func verifyRework(t *testing.T, ctx context.Context, s *domain.Store, machine, worker string, original json.RawMessage, returned AcceptanceDecision) {
	t.Helper()
	project := returned.ProjectID
	launch := func(run, step, previous string) {
		t.Helper()
		var m map[string]any
		if err := json.Unmarshal(original, &m); err != nil {
			t.Fatal(err)
		}
		m["request_id"] = "dispatch-" + run
		d := m["data"].(map[string]any)
		d["execution_id"] = run
		d["step"] = map[string]any{"id": step, "revision": 2}
		d["previous_execution_id"] = previous
		raw, _ := json.Marshal(m)
		for i := 0; i < 2; i++ {
			out, err := Dispatch(ctx, s, machine, worker, raw)
			if err != nil || !bytes.Contains(out, []byte(`"ok":true`)) {
				t.Fatal(string(out), err)
			}
		}
		until := time.Now().Add(10 * time.Second)
		root := rootFor(machine, project)
		for {
			snap, err := execution.Observe(root, run, nil)
			if err != nil {
				t.Fatal(err)
			}
			if snap.State == "delivered" {
				if err = Sync(ctx, s, root, run); err != nil {
					t.Fatal(err)
				}
				n := 0
				for _, e := range snap.Events {
					if e.Type == "upstream_started" {
						n++
					}
				}
				if n != 1 {
					t.Fatal("duplicate launch", run, n)
				}
				return
			}
			if snap.State == "failed" || time.Now().After(until) {
				t.Fatalf("%s: %s %s", run, snap.State, snap.FailureCode)
			}
			time.Sleep(40 * time.Millisecond)
		}
	}
	launch("revised-work", "step-work", "run-work")
	launch("revised-check", "step-acceptance", "accept-run")
	a, err := s.Artifact(ctx, project, "revised-work", "reply")
	if err != nil {
		t.Fatal(err)
	}
	d := returned
	d.ExecutionID = "revised-check"
	d.StepRevision++
	d.DecisionID = "approve-revised"
	d.Outcome = "passed"
	d.Evidence = "Verified the revised candidate includes the review date."
	d.CheckedAt = time.Now().UTC()
	if RecordAcceptance(ctx, s, machine, d) == nil {
		t.Fatal("old candidate accepted for revised work")
	}
	d.CandidateExecutionID = a.ExecutionID
	d.ArtifactID = a.ArtifactID
	d.Locator = a.Locator
	d.Version = a.Version
	if err := RecordAcceptance(ctx, s, machine, d); err != nil {
		t.Fatal(err)
	}
	if err := RecordAcceptance(ctx, s, machine, returned); err != nil {
		t.Fatal("replayed old decision", err)
	}
	var v struct {
		Tasks []struct {
			State   string
			History []struct {
				Decision string `json:"decision_event_id"`
			} `json:"rework_history"`
		}
	}
	if err := projectdata.Read(ctx, s, "project.read", map[string]string{"project_id": project}, &v); err != nil || len(v.Tasks) != 1 || v.Tasks[0].State != "completed" || len(v.Tasks[0].History) != 1 || v.Tasks[0].History[0].Decision != "user-accept-"+key(returned.DecisionID) {
		t.Fatal(v, err)
	}
}

func exerciseQuotaWait(t *testing.T, ctx context.Context, s *domain.Store, machine, worker, dir, mode string) {
	t.Helper()
	project := "project-daily"
	root := rootFor(machine, project)
	automatic := mode != "quota_wait"
	run := "run-work"
	var v projectdata.ProjectView
	var err error
	deadline := time.Now().Add(15 * time.Second)
	for {
		v, err = projectdata.View(ctx, s, project)
		if err != nil {
			t.Fatal(err)
		}
		waiting := false
		for _, e := range v.Executions {
			if e.ID == run && e.State == "waiting_quota" {
				waiting = true
			}
		}
		if waiting {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("waiting state missing: %+v", v.Executions)
		}
		time.Sleep(40 * time.Millisecond)
	}
	snap, err := execution.Observe(root, run, nil)
	if err != nil || snap.State != "waiting_quota" {
		t.Fatal(snap.State, err)
	}
	if len(v.Executions) != (map[bool]int{true: 2, false: 1}[automatic]) {
		t.Fatal("unexpected replacement under default wait")
	}
	if automatic {
		if mode == "quota_return" {
			if err := os.WriteFile(filepath.Join(dir, "hold-alternate"), nil, 0600); err != nil {
				t.Fatal(err)
			}
		}
		cmd := json.RawMessage(`{"version":"crew.v1","kind":"request","request_id":"allow-auto","op":"settings.update","data":{"expected_settings":{"quota_policy":"wait","allow_project_git_upload":false},"settings":{"quota_policy":"find_employee","allow_project_git_upload":false}}}`)
		result, err := s.Call(ctx, cmd)
		if err != nil || !bytes.Contains(result, []byte(`"ok":true`)) {
			t.Fatal(string(result), err)
		}
		if mode == "quota_return" {
			exit, err := quotaExitTicket(snap)
			if err != nil {
				t.Fatal(err)
			}
			reserved, err := s.ReserveQuotaContinuation(ctx, exit)
			if err != nil || reserved == "" {
				t.Fatal("alternate reservation", reserved, err)
			}
			late := json.RawMessage(`{"version":"crew.v1","kind":"request","request_id":"late-stop-original","op":"execution.stop","data":{"project_id":"project-daily","execution_id":"run-work"}}`)
			out, err := Stop(ctx, s, machine, late)
			if err != nil || !bytes.Contains(out, []byte(`"ok":true`)) {
				t.Fatal(string(out), err)
			}
			v, err := projectdata.View(ctx, s, project)
			if err != nil {
				t.Fatal(err)
			}
			states := map[string]string{}
			for _, e := range v.Executions {
				states[e.ID] = e.State
			}
			if states[run] != "exited" || states[reserved] != "reserved" {
				t.Fatal("late stop changed quota continuation", states)
			}
			back := json.RawMessage(`{"version":"crew.v1","kind":"request","request_id":"back-to-wait","op":"settings.update","data":{"expected_settings":{"quota_policy":"find_employee","allow_project_git_upload":false},"settings":{"quota_policy":"wait","allow_project_git_upload":false}}}`)
			result, err = s.Call(ctx, back)
			if err != nil || !bytes.Contains(result, []byte(`"ok":true`)) {
				t.Fatal(string(result), err)
			}
			if err = os.WriteFile(filepath.Join(dir, "available"), nil, 0600); err != nil {
				t.Fatal(err)
			}
			defer os.Remove(filepath.Join(dir, "hold-alternate"))
		}
	} else if err = os.WriteFile(filepath.Join(dir, "available"), []byte("1"), 0600); err != nil {
		t.Fatal(err)
	}
	if os.Getenv("CREW_VERIFY_OFFLINE_QUOTA") == "1" {
		if err = s.Close(); err != nil {
			t.Fatal(err)
		}
		deadline = time.Now().Add(90 * time.Second)
		// The desktop connection is closed. Observe only the local inbox here.
		for {
			deliveries, _ := filepath.Glob(filepath.Join(root, "quota-*", "delivery.txt"))
			if len(deliveries) == 1 {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("detached observer failed to resume without desktop")
			}
			time.Sleep(100 * time.Millisecond)
		}
		s, err = domain.Open(machine)
		if err != nil {
			t.Fatal(err)
		}
		defer s.Close()
	} else {
		for i := 0; i < 2; i++ {
			if err = Recover(ctx, s, machine, worker, project); err != nil {
				t.Fatal(err)
			}
		}
	}

	for {
		v, err = projectdata.View(ctx, s, project)
		if err != nil {
			t.Fatal(err)
		}
		expected := 2
		if automatic {
			expected++
		}
		if mode == "quota_return" {
			expected++
		}
		if len(v.Executions) == expected {
			for _, next := range v.Executions {
				if next.ID != run && next.ID != "warmup" && next.State == "exited" {
					value, err := ReadArtifact(ctx, s, project, next.ID, "reply")
					if err != nil || string(value) != "PROJECT_RUN_OK" {
						t.Fatal(string(value), err)
					}
					resumed, err := execution.Observe(root, next.ID, nil)
					want := snap.Request.Managed.Employee
					if strings.HasPrefix(mode, "quota_provider_") {
						want = "employee-alternate"
						if resumed.Request.ChannelID != "channel-alternate" || resumed.Request.ProviderRef != "codex-provider:"+strings.TrimPrefix(mode, "quota_provider_") {
							t.Fatal("replacement route changed")
						}
					}
					if mode == "quota_auto" {
						want = "employee-alternate"
						body, e := os.ReadFile(filepath.Join(root, next.ID, "received-prompt"))
						if e != nil || !bytes.Contains(body, []byte(`"from_execution_id":"run-work"`)) {
							t.Fatal("handoff packet missing", e)
						}
					}
					if err != nil || resumed.Request.Workspace != snap.Request.Workspace || resumed.Request.Managed.Employee != want {
						t.Fatal("wrong successor binding", err)
					}
					var page struct {
						Events []struct {
							ID    string `json:"event_id"`
							Event string
							Data  struct {
								Status string
								At     time.Time `json:"sampled_at"`
							}
						}
					}
					if err := projectdata.Read(ctx, s, "events.read", map[string]any{"project_id": project, "after_seq": 0, "limit": 100}, &page); err != nil {
						t.Fatal(err)
					}
					finished := false
					for _, ev := range page.Events {
						if ev.Event == "resource.observed" && ev.ID == "quota-"+key(next.ID+"/"+ev.Data.At.UTC().Format(time.RFC3339Nano)+"/"+ev.Data.Status) {
							finished = true
						}
					}
					if !finished {
						break
					}
					starts := 0
					for _, r := range v.Executions {
						if r.ID == run || r.ID == "warmup" {
							continue
						}
						actual, _ := execution.Observe(root, r.ID, nil)
						for _, event := range actual.Events {
							if event.Source == "host" && event.Type == "upstream_started" {
								starts++
							}
						}
					}
					if starts != 1 {
						t.Fatal("continuation native starts", starts)
					}
					return
				}
			}
		}
		if time.Now().After(deadline) {
			t.Fatal(v.Executions)
		}
		time.Sleep(40 * time.Millisecond)
	}
}
