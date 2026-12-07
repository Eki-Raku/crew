package native

import (
	"context"
	"errors"
	"os/exec"
	"time"
)

const codexOpenAIProvider = `model_provider="openai"`

func checkCodexLogin(ctx context.Context, program, workspace string) error {
	unverified := errors.New("无法离线确认本机 Codex 仍使用 ChatGPT 登录，请核对登录状态后重试")
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, program, "login", "status", "-c", codexOpenAIProvider)
	cmd.Dir = workspace
	hideNativeProbe(cmd)
	cmd.WaitDelay = time.Second
	// Codex may print a masked API key. Classify the status as it arrives and
	// discard every other byte. Do not keep diagnostics or expose them to the UI.
	var status codexStatusMatch
	cmd.Stderr = &status
	if err := cmd.Run(); err != nil || !status.chatGPT || status.matched != 0 {
		return unverified
	}
	return nil
}

type codexStatusMatch struct {
	matched int
	chatGPT bool
}

func (s *codexStatusMatch) Write(p []byte) (int, error) {
	const status = "Logged in using ChatGPT"
	for _, b := range p {
		switch {
		case b == '\n':
			s.chatGPT, s.matched = s.matched == len(status) || s.matched == len(status)+1, 0
		case s.matched < 0:
		case s.matched == len(status) && b == '\r':
			s.matched++
		case s.matched >= len(status) || status[s.matched] != b:
			s.matched = -1
		default:
			s.matched++
		}
	}
	return len(p), nil
}
