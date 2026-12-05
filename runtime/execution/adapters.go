package execution

import (
	"crew.local/runtime/domain"
	"crew.local/runtime/internal/nativeenv"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Failure carries a stable cause that is safe to expose to an observer.
type Failure struct {
	Code string `json:"code"`
}

func (e *Failure) Error() string { return e.Code }
func failure(code string) error  { return &Failure{code} }

type timedFailure struct {
	*Failure
	At           time.Time
	TimeBasis    string
	SourceOffset string
}

func (e *timedFailure) Unwrap() error { return e.Failure }

var nativeFailureClock = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?(Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])$`)

func nativeTerminalFailure(raw []byte, code string) error {
	f := &timedFailure{Failure: &Failure{code}, At: time.Now().UTC(), TimeBasis: "host_confirmed"}
	var clock struct {
		Timestamp json.RawMessage `json:"timestamp"`
		CreatedAt json.RawMessage `json:"created_at"`
	}
	_ = json.Unmarshal(raw, &clock) // The native line has already been decoded.
	for _, field := range []json.RawMessage{clock.Timestamp, clock.CreatedAt} {
		var stamp string
		if json.Unmarshal(field, &stamp) != nil {
			continue
		}
		match := nativeFailureClock.FindStringSubmatch(stamp)
		if match == nil {
			continue
		}
		at, err := time.Parse(time.RFC3339Nano, stamp)
		if err != nil || at.IsZero() || at.UTC().Year() < 0 || at.UTC().Year() > 9999 {
			continue
		}
		f.At, f.TimeBasis = at.UTC(), "source"
		if match[1] != "-00:00" {
			f.SourceOffset = match[1]
		}
		break
	}
	return f
}

func localStartupFailure(r Request, diagnostics string, fallback error) error {
	if r.upstream() != "antigravity" {
		return fallback
	}
	file, err := os.Open(diagnostics)
	if err != nil {
		return fallback
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, 4096))
	message := strings.TrimSpace(string(data))
	if err == nil && strings.HasPrefix(message, "error: invalid model selection") && strings.Contains(message, "conflicts with --effort") {
		return failure("model_effort_conflict")
	}
	return fallback
}

func (r Request) upstream() string {
	if r.Harness == "" {
		return "codex"
	}
	return r.Harness
}
func (r Request) taskPrompt() string {
	if r.DutyPrompt == "" {
		return r.Prompt
	}
	return "Role instructions:\n" + r.DutyPrompt + "\n\nTask:\n" + r.Prompt
}

func localCommand(r Request, program, output string) (*exec.Cmd, domain.DutyPromptMode) {
	mode := domain.DutyPromptUnknown
	var args []string
	switch r.upstream() {
	case "codex":
		mode = domain.DutyPromptAtLaunch
		sandbox := "read-only"
		if r.WorktreeWrite && r.Managed != nil && r.Managed.Intent {
			sandbox = "workspace-write"
		}
		args = []string{"exec", "-s", sandbox}
		if r.provider.ID != "" {
			args = append(args, r.provider.args()...)
		} else if (r.ChannelRevision > 0 || r.LocalSubscription) && r.ProviderRef == "" {
			// A verified subscription must keep its own provider when the user
			// selects a gateway as the native application's new default.
			args = append(args, "-c", `model_provider="openai"`)
		}
		if r.LocalSubscription {
			args = append(args, "-c", `forced_login_method="chatgpt"`)
		}
		if r.Effort != "" {
			args = append(args, "-c", "model_reasoning_effort="+strconv.Quote(r.Effort))
		}
		if r.ResumeSession != "" {
			args = append(args, "resume")
		}
		args = append(args, "--skip-git-repo-check", "--json", "-o", output)
	case "antigravity":
		mode = domain.DutyPromptAtLaunch
		args = []string{"--mode", "plan", "--sandbox", "--output-format", "stream-json"}
		if r.Effort != "" {
			args = append(args, "--effort", r.Effort)
		}
		if r.ResumeSession != "" {
			args = append(args, "--conversation", r.ResumeSession)
		}
	case "claude":
		mode = domain.DutyPromptAtLaunch
		args = []string{"--permission-mode", "plan", "--strict-mcp-config", "--tools", "", "--verbose", "--output-format", "stream-json"}
		if r.ResumeSession != "" {
			args = append(args, "--resume", r.ResumeSession)
		}
		if r.DutyPrompt != "" {
			args = append(args, "--append-system-prompt", r.DutyPrompt)
		}
	}
	if r.Model != "" {
		args = append(args, "--model", r.Model)
	}
	prompt := r.taskPrompt()
	switch r.upstream() {
	case "antigravity":
		args = append(args, "--print=Task input:\n"+prompt)
	case "claude":
		args = append(args, "--print")
		prompt = r.Prompt
	default:
		if r.ResumeSession != "" {
			args = append(args, r.ResumeSession)
		}
		args = append(args, "-")
	}
	cmd := exec.Command(program, args...)
	cmd.Env = nativeenv.ForCLI()
	if r.LocalSubscription && r.upstream() == "codex" {
		env := cmd.Env[:0]
		for _, entry := range cmd.Env {
			key, _, _ := strings.Cut(entry, "=")
			switch strings.ToUpper(key) {
			case "OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL":
				continue
			}
			env = append(env, entry)
		}
		cmd.Env = env
	}
	cmd.Dir = r.Workspace
	if r.upstream() != "antigravity" {
		cmd.Stdin = strings.NewReader(prompt)
	}
	return cmd, mode
}

type nativeStream struct {
	provider, workspace, session, answer string
	complete                             bool
	problem                              string
	serviceTurn                          bool
	serviceOnActualModel                 bool
	keySource                            string
	actualModel, assistantText           string
	requireText                          bool
	codexTurnEnded                       bool
	codexUsage                           *domain.CodexTurnUsage
}
type nativeEvent struct {
	ParentToolUseID *string         `json:"parent_tool_use_id"`
	APIKeySource    string          `json:"apiKeySource"`
	NumTurns        int             `json:"num_turns"`
	ModelUsage      json.RawMessage `json:"modelUsage"`

	Usage        json.RawMessage `json:"usage"`
	Type         string          `json:"type"`
	Subtype      string          `json:"subtype"`
	Event        json.RawMessage `json:"event"`
	Thread       string          `json:"thread_id"`
	Session      string          `json:"session_id"`
	Conversation string          `json:"conversation_id"`
	Cwd          string          `json:"cwd"`
	Init         struct {
		Cwd string `json:"cwd"`
	} `json:"init"`
	Step struct {
		ID string `json:"conversation_id"`
	} `json:"step_update"`
	Result  json.RawMessage `json:"result"`
	IsError *bool           `json:"is_error"`
	Message json.RawMessage `json:"message"`
	Error   json.RawMessage `json:"error"`
	Status  int             `json:"error_status"`
}

func sameWorkspace(a, b string) bool {
	x, err := os.Stat(a)
	if err != nil {
		return false
	}
	y, err := os.Stat(b)
	return err == nil && os.SameFile(x, y)
}

// read returns an evidence kind and an ID only on native session binding.
func (s *nativeStream) read(b []byte) (kind, identity string, err error) {
	var e nativeEvent
	if err = json.Unmarshal(b, &e); err != nil {
		return "", "", failure("invalid_native_event")
	}
	var id, cwd string
	kind = e.Type
	s.codexUsage = nil
	switch s.provider {
	case "codex":
		if kind == "turn.started" {
			s.codexTurnEnded = false
		}
		if kind == "thread.started" {
			if e.Thread == "" {
				return "", "", failure("missing_native_session")
			}
			id = e.Thread
			identity = id
		}
		if kind == "turn.completed" {
			if s.session == "" {
				return "", "", failure("missing_native_session")
			}
			if !s.codexTurnEnded {
				s.codexUsage = parseCodexUsage(e.Usage)
			}
			s.codexTurnEnded = true
			s.complete = true
		}
		if kind == "turn.failed" {
			if quotaDenial(e.Error) {
				s.problem = "quota_denial"
				return "turn.quota_denial", "", nil
			}
			return "", "", nativeTerminalFailure(b, "upstream_failed")
		}
	case "antigravity":
		if json.Unmarshal(e.Event, &kind) != nil {
			kind = ""
		}
		switch kind {
		case "init":
			if e.Conversation == "" {
				return "", "", failure("missing_native_session")
			}
			id = e.Conversation
			identity = id
			cwd = e.Init.Cwd
		case "step_update":
			id = e.Step.ID
		case "result":
			if s.session == "" {
				return "", "", failure("missing_native_session")
			}
			var result struct {
				ID            string          `json:"conversation_id"`
				Status        string          `json:"status"`
				Response      string          `json:"response"`
				DeniedActions json.RawMessage `json:"denied_actions"`
			}
			if json.Unmarshal(e.Result, &result) != nil {
				return "", "", failure("invalid_native_result")
			}
			id = result.ID
			if result.Status == "SUCCESS" && id != "" {
				if s.requireText {
					switch denied := strings.TrimSpace(string(result.DeniedActions)); denied {
					case "", "null", "[]", "0", "false":
					default:
						return "", "", failure("native_actions_denied")
					}
					if strings.TrimSpace(result.Response) == "" {
						return "", "", failure("native_product_unreadable")
					}
				}
				s.complete = true
				s.answer = result.Response
			} else {
				if quotaDenial(e.Error) || quotaDenial(e.Result) {
					s.problem = "quota_denial"
					return "result.quota_denial", "", nil
				}
				return "", "", nativeTerminalFailure(b, "upstream_failed")
			}
		}
	case "claude":
		if e.ParentToolUseID != nil {
			return kind, "", nil
		}
		id = e.Session
		if kind == "system" && e.Subtype == "init" {
			s.keySource = e.APIKeySource
		}
		if kind == "system" && e.Subtype == "init" {
			if id == "" {
				return "", "", failure("missing_native_session")
			}
			identity = id
			cwd = e.Cwd
		}
		if kind == "system" && e.Subtype == "api_retry" {
			kind = "api_retry"
			if e.Status == 429 {
				s.problem = "rate_limited"
			}
		}
		if kind == "assistant" {
			var message struct {
				Model   string
				Content []struct{ Type, Text string }
			}
			if len(e.Message) > 0 && json.Unmarshal(e.Message, &message) != nil {
				return "", "", failure("invalid_native_event")
			}
			if e.Session != "" && e.Session == s.session && message.Model != "" && len(e.Error) == 0 {
				var body strings.Builder
				for _, block := range message.Content {
					if block.Type == "text" {
						body.WriteString(block.Text)
					}
				}
				if s.actualModel != "" && s.actualModel != message.Model {
					return "", "", failure("channel_model_unverified")
				}
				s.actualModel = message.Model
				s.assistantText = body.String()
			}
			var category string
			if json.Unmarshal(e.Error, &category) == nil {
				switch category {
				case "rate_limit", "rate_limited":
					s.problem = "rate_limited"
				case "model_not_found", "authentication_failed":
					s.problem = category
				}
			}
		}
		if kind == "result" {
			if s.session == "" {
				return "", "", failure("missing_native_session")
			}
			if e.IsError == nil {
				return "", "", failure("invalid_native_result")
			}
			if *e.IsError || e.Subtype != "success" {
				if s.problem == "" {
					s.problem = "upstream_failed"
				}
				return "", "", nativeTerminalFailure(b, s.problem)
			} else if json.Unmarshal(e.Result, &s.answer) == nil && id != "" {
				s.complete = true
				for model, usage := range claudeModelCounters(e.ModelUsage) {
					if e.NumTurns > 0 && usage.Provider == "firstParty" &&
						usage.Input != nil && *usage.Input > 0 && usage.Output != nil && *usage.Output > 0 {
						s.serviceTurn = true
						if model == s.actualModel {
							s.serviceOnActualModel = true
						}
					}
				}
				s.problem = ""
			}
		}
	}
	if kind == "" {
		return "", "", failure("invalid_native_event")
	}
	if identity != "" {
		if s.session != "" && identity != s.session {
			return "", "", failure("session_mismatch")
		}
		s.session = identity
		if s.provider != "codex" && !sameWorkspace(cwd, s.workspace) {
			return "", "", failure("workspace_mismatch")
		}
	}
	if id != "" && id != s.session {
		return "", "", failure("session_mismatch")
	}
	return kind, identity, nil
}
