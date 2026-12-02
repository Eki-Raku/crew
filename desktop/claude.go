package main

import (
	"errors"

	"crew.local/runtime/execution"
)

type ClaudeCandidateList struct {
	Connection     string                           `json:"connection"`
	AuthMethod     string                           `json:"auth_method,omitempty"`
	CandidateScope string                           `json:"candidate_scope,omitempty"`
	Candidates     []execution.ClaudeModelCandidate `json:"candidates"`
	Reason         string                           `json:"reason,omitempty"`
}

// ClaudeModelCandidates asks the CLI for its local catalog without sending a model turn.
func (d *Desktop) ClaudeModelCandidates(channelID, kind, credentialRef string) (ClaudeCandidateList, error) {
	channel, err := d.route(channelID, "claude", kind, credentialRef)
	if err != nil {
		return ClaudeCandidateList{}, err
	}
	catalog, err := execution.ClaudeCandidates(d.ctx, channel)
	out := ClaudeCandidateList{Connection: catalog.Connection, AuthMethod: catalog.AuthMethod, Candidates: catalog.Candidates, CandidateScope: catalog.CandidateScope}
	if err != nil {
		var failure *execution.Failure
		if errors.As(err, &failure) {
			out.Reason = failure.Code
		} else {
			out.Reason = "native_probe_failed"
		}
		out.CandidateScope = ""
	}
	return out, nil
}
