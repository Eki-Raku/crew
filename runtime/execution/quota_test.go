package execution

import (
	"encoding/json"
	"testing"
)

func TestCodexQuotaRequiresAccountPermission(t *testing.T) {
	for raw, want := range map[string]string{
		`{"ordinaryUsageAllowed":true,"rateLimits":{"primary":{"usedPercent":100}}}`: "available",
		`{"ordinaryUsageAllowed":false}`:                                             "exhausted",
		`{"rateLimits":{"primary":{"usedPercent":0,"resetsAt":100}}}`:                "unknown",
		`{"rateLimits":{"rateLimitReachedType":"workspace_owner_credits_depleted"}}`: "exhausted",
	} {
		var q codexLimits
		if err := json.Unmarshal([]byte(raw), &q); err != nil || q.status() != want {
			t.Fatal(raw, q.status(), err)
		}
	}
	var stream = nativeStream{provider: "codex", session: "n"}
	k, _, err := stream.read([]byte(`{"type":"turn.failed","error":{"message":"You've hit your usage limit. Try again later."}}`))
	if err != nil || k != "turn.quota_denial" || stream.problem != "quota_denial" {
		t.Fatal(k, err)
	}
	if quotaDenial(json.RawMessage(`{"message":"429 retry later"}`)) {
		t.Fatal("temporary HTTP throttle treated as a quota denial")
	}
}

func TestAgyQuotaUsesOnlyTheSelectedModelPool(t *testing.T) {
	raw := []byte(`{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"remaining_fraction":0},{"remaining_fraction":0.5}]},{"name":"Claude and GPT models","buckets":[{"remaining_fraction":0.4}]}]}}}`)
	for model, want := range map[string]string{"gemini-pro": "exhausted", "gpt-test": "available", "unknown": "unknown"} {
		if got := agyQuota(raw, model); got != want {
			t.Fatalf("%s: got %s", model, got)
		}
	}
}
