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
	Channel  string        `json:"channel"`
	Web      ProbeWeb      `json:"web"`
	Fallback ProbeFallback `json:"fallback"`
	Windows  []ProbeWindow `json:"windows"`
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
		web := readResult{Code: NotSignedIn}
		if opt.Web != nil {
			web = opt.Web.read(ctx, app, now())
		}
		channel := ProbeChannel{
			Channel: app,
			Web:     ProbeWeb{Code: probeCode(web.reportedCode()), HTTPStatus: web.HTTPStatus},
			Windows: []ProbeWindow{},
		}
		if web.KeychainDenied && channel.Web.Code != KeychainDenied {
			channel.Web.CredentialCode = KeychainDenied
		}
		source, result := "web", web
		if web.Code != "" && app != "claude" {
			var program string
			if opt.Resolve != nil {
				if path, err := opt.Resolve(app); err == nil {
					program = path
				}
			}
			source, result = opt.Fallback.read(ctx, app, program)
			if source != "" {
				channel.Fallback = ProbeFallback{Source: source, Code: probeCode(result.Code)}
			}
		}
		if result.Code == "" {
			for i, w := range result.Windows {
				channel.Windows = append(channel.Windows, probeWindow(app, source, i, w))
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

func probeWindow(app, source string, index int, w q.Window) ProbeWindow {
	id, label := w.ID, w.Label
	if app == "antigravity" {
		// The Antigravity parser accepts free-form bucket names. Emit only
		// known labels and identifiers in the diagnostic output.
		switch id {
		case "five_hour", "seven_day", "30_day":
		default:
			id = "window_" + strconv.Itoa(index+1)
		}
		switch label {
		case "Weekly", "Daily", "Monthly", "Five Hours", "five_hour", "seven_day", "30_day":
		default:
			label = id
		}
	}
	pct := math.Round(w.Remaining*1000) / 10
	return ProbeWindow{id, label, json.Number(strconv.FormatFloat(pct, 'f', 1, 64)), w.Reset, source}
}
