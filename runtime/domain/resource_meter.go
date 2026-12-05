package domain

import (
	"encoding/json"
	"math/big"
	"strings"
)

const maxSafeInteger = 9007199254740991

type resourceMeter struct {
	Source          string          `json:"source"`
	Model           string          `json:"model,omitempty"`
	BindingRevision json.RawMessage `json:"binding_revision,omitempty"`
	CounterID       string          `json:"counter_id,omitempty"`
	Window          json.RawMessage `json:"window,omitempty"`
	TokenBreakdown  json.RawMessage `json:"token_breakdown,omitempty"`
	SampleOffset    string          `json:"sample_offset,omitempty"`
	EstimateMethod  string          `json:"estimate_method,omitempty"`
	AccountRef      string          `json:"account_ref,omitempty"`
}

type meterWindow struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Group       string `json:"group,omitempty"`
	ResetTime   string `json:"reset_time,omitempty"`
	ResetOffset string `json:"reset_offset,omitempty"`
}

type tokenBreakdown struct {
	FreshInput              *json.RawMessage `json:"fresh_input"`
	CacheRead               *json.RawMessage `json:"cache_read"`
	CacheWrite              *json.RawMessage `json:"cache_write"`
	Output                  *json.RawMessage `json:"output"`
	InputSemantics          string           `json:"input_semantics"`
	OutputIncludesReasoning *bool            `json:"output_includes_reasoning"`
}

func (a resourceSample) validateMeter(value float64) error {
	var m resourceMeter
	if err := decode(a.Meter, &m); err != nil {
		return err
	}
	if a.Model != "" || a.Until != "" ||
		a.Scope == "cumulative" && m.CounterID == "" || a.Estimated && m.EstimateMethod == "" {
		return invalid("A display meter cannot carry a permit and needs a counter or method when applicable.")
	}
	if m.SampleOffset != "" && !validSourceOffset(m.SampleOffset) || m.BindingRevision != nil && !safeMeterInteger(m.BindingRevision, 1) {
		return invalid("Invalid meter offset or binding revision.")
	}
	if a.Value != nil && value == 0 && (*a.Value)[0] == '-' && nonzeroSignificand(*a.Value) {
		return invalid("The meter value must be nonnegative.")
	}
	if a.Measure == "tokens" && (a.Unit != "tokens" || a.Value != nil && !safeMeterInteger(*a.Value, 0)) {
		return invalid("Token measurements require the tokens unit and a nonnegative safe integer or null.")
	}
	if m.TokenBreakdown != nil {
		if a.Measure != "tokens" || a.Scope == "remaining" {
			return invalid("Token breakdowns require a delta or cumulative token measurement.")
		}
		if err := validateTokenBreakdown(m.TokenBreakdown); err != nil {
			return err
		}
	}
	if m.Window == nil {
		return nil
	}
	var w meterWindow
	if err := decode(m.Window, &w); err != nil {
		return err
	}
	if w.ResetTime != "" && !validInstant(w.ResetTime) ||
		w.ResetOffset != "" && (w.ResetTime == "" || !validSourceOffset(w.ResetOffset)) {
		return invalid("Invalid meter window reset time or offset.")
	}
	if a.Measure == "quota" && a.Unit == "fraction" && a.Scope == "remaining" &&
		a.Value != nil && (value > 1 || value == 1 && exceedsOne(*a.Value)) {
		return invalid("A remaining quota window fraction must be between zero and one.")
	}
	return nil
}

func validateTokenBreakdown(raw json.RawMessage) error {
	var b tokenBreakdown
	if err := decode(raw, &b); err != nil {
		return err
	}
	if b.InputSemantics != "includes_cache" && b.InputSemantics != "excludes_cache" {
		return invalid("Unknown native token input semantics.")
	}
	for _, count := range []*json.RawMessage{b.FreshInput, b.CacheRead, b.CacheWrite, b.Output} {
		if count != nil && !safeMeterInteger(*count, 0) {
			return invalid("Each token count must be a nonnegative safe integer or null.")
		}
	}
	return nil
}

func nonzeroSignificand(raw json.RawMessage) bool {
	stamp := string(raw)
	if i := strings.IndexAny(stamp, "eE"); i >= 0 {
		stamp = stamp[:i]
	}
	return strings.ContainsAny(stamp, "123456789")
}

func safeMeterInteger(raw json.RawMessage, minimum int64) bool {
	var approximate *float64
	if json.Unmarshal(raw, &approximate) != nil || approximate == nil || *approximate < float64(minimum) || *approximate > maxSafeInteger {
		return false
	}
	if *approximate == 0 {
		return !nonzeroSignificand(raw)
	}
	// Check beyond float64 precision. The nonzero finite approximation bounds
	// the effective exponent even if the input uses scientific notation.
	value, ok := new(big.Rat).SetString(string(raw))
	return ok && value.IsInt() && value.Num().Cmp(big.NewInt(minimum)) >= 0 && value.Num().Cmp(big.NewInt(maxSafeInteger)) <= 0
}

func meterRevisionMatches(raw json.RawMessage, revision int) bool {
	var value float64
	return json.Unmarshal(raw, &value) == nil && value == float64(revision)
}

func exceedsOne(raw json.RawMessage) bool {
	value, ok := new(big.Rat).SetString(string(raw))
	return !ok || value.Num().Cmp(value.Denom()) > 0
}
