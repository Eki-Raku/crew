package execution

import (
	"context"
	"testing"
)

func TestUnsupportedChannelCannotProbeOrFallBackToNativeLogin(t *testing.T) {
	r := Request{ChannelID: "c", Harness: "claude"}
	c := Channel{ID: "c", AppID: "claude", Enabled: true, Kind: "api", ProviderScope: "other"}
	for _, kind := range []string{"relay", "api", "subscription"} {
		c.Kind = kind
		c.CredentialRef = "os-profile:other"
		p, err := ProbeChannel(context.Background(), c)
		if err == nil || p.Connection == "verified" || p.Models != nil {
			t.Fatal(p, err)
		}
		if _, err = r.BindChannel(c); err == nil {
			t.Fatal("silent fallback for", kind)
		}
	}
}
