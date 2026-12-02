package execution

// Channel is resolved locally by the caller. Credentials stay with the native
// CLI profile, or with the dedicated Grok Bot routine in the worker environment.
type Channel struct {
	ID            string `json:"id"`
	AppID         string `json:"app_id"`
	Kind          string `json:"kind,omitempty"`
	CredentialRef string `json:"credential_ref,omitempty"`
	Enabled       bool   `json:"enabled"`
	ProviderScope string `json:"provider_scope"`
	Executable    string `json:"executable,omitempty"`
	RoutineID     string `json:"routine_id,omitempty"`
}

func (c Channel) usesNativeProfile() bool {
	return c.CredentialRef == "" || c.CredentialRef == "os-profile:native-default" || c.CredentialRef == "os-profile:"+c.AppID+"-default"
}

// BindChannel freezes the matching channel's nonsecret routing data on the execution.
// Native CLI channels use the current native login on this runner.
func (r Request) BindChannel(c Channel) (Request, error) {
	if !c.Enabled {
		return r, failure("channel_disabled")
	}
	if c.ID == "" || c.AppID == "" || c.ProviderScope == "" || r.Harness != c.AppID || r.ChannelID != c.ID {
		return r, failure("channel_mismatch")
	}
	r.ProviderRef = ""
	switch c.AppID {
	case "codex", "antigravity", "claude":
		if selectedProvider(c.AppID, c.Kind, c.CredentialRef) || claudeProfile(c.AppID, c.Kind, c.CredentialRef) {
			r.ProviderRef = c.CredentialRef
		} else if c.Kind != "" && c.Kind != "subscription" {
			return r, failure("unsupported_channel_kind")
		} else if !c.usesNativeProfile() {
			return r, failure("unsupported_credential_reference")
		}
		if c.RoutineID != "" {
			return r, failure("unsupported_local_option")
		}
	case "grokbot":
		if c.RoutineID == "" || c.Executable != "" {
			return r, failure("routine_identity_required")
		}
	default:
		return r, failure("unsupported_upstream")
	}
	r.Executable = c.Executable
	r.ProviderScope = c.ProviderScope
	r.RoutineID = c.RoutineID
	return r, nil
}
