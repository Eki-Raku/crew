package quota

import (
	"context"
	"encoding/json"
	"math"
	"strconv"
	"time"

	q "crew.local/runtime/internal/quotareading"
)

type ProbeOptions struct {
	Web      *Fetcher
	Fallback Fallbacks
	Resolve  func(channel string) (string, error)
	Now      func() time.Time
}

type ProbeReport struct {
	Channels []ProbeChannel `json:"channels"`
}

type ProbeChannel struct {
	Channel    string            `json:"channel"`
	Web        *ProbeWeb         `json:"web,omitempty"`
	Native     *ProbeFallback    `json:"native,omitempty"`
	ExtraUsage *ClaudeExtraUsage `json:"extra_usage,omitempty"`
	Fallback   ProbeFallback     `json:"fallback"`
	Windows    []ProbeWindow     `json:"windows"`
}

type ProbeWeb struct {
	Code           string `json:"code"`
	HTTPStatus     int    `json:"http_status,omitempty"`
	CredentialCode string `json:"credential_code,omitempty"`
}

type ProbeFallback struct {
	Source string `json:"source,omitempty"`
	Code   string `json:"code,omitempty"`
}

type ProbeWindow struct {
	Window       string      `json:"window"`
	Label        string      `json:"label"`
	RemainingPct json.Number `json:"remaining_pct"`
	ResetTime    *time.Time  `json:"reset_time"`
	Source       string      `json:"source"`
}

// Probe reads each supported channel once and keeps only the safe display
// fields. It does not create a collector or open a store.
func Probe(ctx context.Context, channels []string, opt ProbeOptions) ProbeReport {
	now := opt.Now
	if now == nil {
		now = time.Now
	}
	report := ProbeReport{Channels: make([]ProbeChannel, 0, len(channels))}
	for _, app := range channels {
		channel := ProbeChannel{Channel: app, Windows: []ProbeWindow{}}
		resolve := func() string {
			if opt.Resolve != nil {
				path, _ := opt.Resolve(app)
				return path
			}
			return ""
		}
		source := "web"
		var result readResult
		if app == "antigravity" {
			source = agySource
			// Skip even executable discovery when the gateway owns this route.
			program := ""
			if !opt.Fallback.Local.agyGateway() {
				program = resolve()
			}
			result = opt.Fallback.antigravity(ctx, program, now(), false)
			channel.Native = &ProbeFallback{Source: source, Code: probeCode(result.reportedCode())}
		} else {
			result = readResult{Code: NotSignedIn}
			if opt.Web != nil {
				result = opt.Web.read(ctx, app, now())
			}
			channel.Web = &ProbeWeb{Code: probeCode(result.reportedCode()), HTTPStatus: result.HTTPStatus}
			if result.KeychainDenied && channel.Web.Code != KeychainDenied {
				channel.Web.CredentialCode = KeychainDenied
			}
			if result.Code != "" && app == "codex" {
				source, result = opt.Fallback.codex(ctx, resolve())
				if source != "" {
					channel.Fallback = ProbeFallback{Source: source, Code: probeCode(result.Code)}
				}
			} else if result.needsClaudeCLI && opt.Fallback.Local.claudeProfile() != "" {
				cachedSource, cached := opt.Fallback.claudeUsage(ctx, resolve(), result.AccountRef, now, make(map[string]time.Time))
				if cachedSource != "" {
					source, result = cachedSource, cached
					channel.Fallback = ProbeFallback{Source: source, Code: "ok"}
				}
			}
		}
		if result.Code == "" {
			channel.ExtraUsage = result.ExtraUsage
			for _, w := range result.Windows {
				channel.Windows = append(channel.Windows, probeWindow(source, w))
			}
		}
		report.Channels = append(report.Channels, channel)
	}
	return report
}

func probeCode(code string) string {
	if code == "" {
		return "ok"
	}
	return code
}

func probeWindow(source string, w q.Window) ProbeWindow {
	pct := math.Round(w.Remaining*1000) / 10
	return ProbeWindow{w.ID, w.Label, json.Number(strconv.FormatFloat(pct, 'f', 1, 64)), w.Reset, source}
}
