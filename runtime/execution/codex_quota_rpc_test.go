//go:build darwin || linux

package execution

import (
	"os"
	"path/filepath"
	"testing"

	q "crew.local/runtime/internal/quotareading"
)

func TestCodexDisplayQuotaRPCPreservesNamedBuckets(t *testing.T) {
	fake := filepath.Join(t.TempDir(), "fixture-app-server")
	program := `#!/usr/bin/env python3
import json, sys
assert sys.argv[1:4] == ["app-server", "--listen", "stdio://"]
def expect(method):
    request = json.loads(sys.stdin.readline())
    assert request["method"] == method, method
    return request
def reply(request, result):
    print(json.dumps({"id": request["id"], "result": result}), flush=True)
reply(expect("initialize"), {"userAgent": "fixture"})
expect("initialized")
account = expect("account/read")
assert account["params"] == {"refreshToken": False}
reply(account, {"account": {"type": "chatgpt", "email": "fixture@example.invalid"}})
reply(expect("account/rateLimits/read"), {
    "accountId": "fixture-account",
    "rateLimits": {"primary": {"usedPercent": 20, "windowDurationMins": 10080}},
    "rateLimitsByLimitId": {"fixture-model": {"primary": {"usedPercent": 25, "windowDurationMins": 42}}}
})
`
	if err := os.WriteFile(fake, []byte(program), 0700); err != nil {
		t.Fatal(err)
	}
	raw, identity, err := ReadCodexDisplayQuota(t.Context(), fake)
	if err != nil {
		t.Fatal(err)
	}
	windows := q.Codex(raw)
	if identity != "fixture-account" || len(windows) != 2 || windows[0].ID != "seven_day" ||
		windows[1].ID != "other" || windows[1].Label != "42m" || windows[1].Group != "fixture-model / 42m" {
		t.Fatalf("RPC windows %+v", windows)
	}
}
