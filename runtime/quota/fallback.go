package quota

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"

	"crew.local/runtime/domain"
	q "crew.local/runtime/internal/quotareading"
)

type CodexAppServer interface {
	ReadRateLimits(context.Context, string) (json.RawMessage, string, error)
}

type CommandRunner interface {
	Run(context.Context, string, ...string) ([]byte, error)
}

type Fallbacks struct {
	Codex    CodexAppServer
	Commands CommandRunner
}

func (f Fallbacks) read(ctx context.Context, t domain.QuotaTarget) (string, readResult) {
	var name string
	switch t.Route.AppID {
	case "codex":
		name = "app-server"
		if f.Codex == nil {
			return "", readResult{}
		}
	case "antigravity":
		name = "agy-usage"
		if f.Commands == nil {
			return "", readResult{}
		}
	default:
		// Claude streams and Codex rollouts enter through their native receipts.
		return "", readResult{}
	}
	if t.Route.ExecutablePath == "" {
		return name, readResult{Code: CLIMissing}
	}
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	if name == "app-server" {
		body, account, err := f.Codex.ReadRateLimits(ctx, t.Route.ExecutablePath)
		defer clear(body)
		if err != nil {
			return name, readResult{Code: commandError(err)}
		}
		if len(body) == 0 || string(body) == "null" {
			return name, readResult{Code: NotSignedIn}
		}
		return name, complete(readResult{AccountRef: accountRef(account)}, q.Codex(body))
	}
	raw, err := f.Commands.Run(ctx, t.Route.ExecutablePath, "usage", "--json")
	defer clear(raw)
	if err != nil {
		return name, readResult{Code: commandError(err)}
	}
	var reply struct {
		Status  string
		Turns   *int `json:"num_turns"`
		Command struct {
			Name string
			Data struct{ Groups []agyGroup }
		}
	}
	if json.Unmarshal(raw, &reply) != nil || reply.Status != "SUCCESS" || reply.Turns == nil ||
		*reply.Turns != 0 || reply.Command.Name != "usage" {
		return name, readResult{Code: ParseFailed}
	}
	return name, complete(readResult{}, agyWindows(reply.Command.Data.Groups))
}

func commandError(err error) string {
	if errors.Is(err, os.ErrNotExist) || errors.Is(err, exec.ErrNotFound) {
		return CLIMissing
	}
	return RequestFailed
}
