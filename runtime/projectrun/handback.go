package projectrun

import (
	"context"
	"encoding/json"
	"errors"

	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
)

// Handback records the ordinary desktop command before consuming it. Recovery
// uses the same durable session ownership if the desktop exits in between.
func Handback(ctx context.Context, s *domain.Store, machine string, request json.RawMessage) (json.RawMessage, error) {
	var e struct {
		envelope
		ID string `json:"request_id"`
	}
	var in struct {
		Project string `json:"project_id"`
		Session string `json:"session_id"`
	}
	if json.Unmarshal(request, &e) != nil || e.Op != "session.handback" || json.Unmarshal(e.Data, &in) != nil {
		return nil, errors.New("session.handback required")
	}
	commandID := e.ID
	response, err := s.Call(ctx, request)
	if err != nil {
		return response, err
	}
	if err = json.Unmarshal(response, &e); err != nil || !e.OK {
		return response, err
	}
	return response, consumeSessionHandback(ctx, s, rootFor(machine, in.Project), in.Project, in.Session, "", commandID)
}

func consumeSessionHandback(ctx context.Context, s *domain.Store, root, project, session, run, command string) error {
	owner, err := s.SessionOwner(ctx, project, session)
	if err != nil || owner.Owner != "reconciling" {
		return err
	}
	// An old host or a replayed button command must not consume a newer handback.
	if run != "" && owner.ExecutionID != run || command != "" && owner.PendingRequestID != command {
		return nil
	}
	err = execution.ConsumeHandback(ctx, root, owner.ExecutionID, owner.PendingRequestID, owner.Epoch)
	if err != nil {
		// The independent host and a reopening window may finish the same request.
		now, readErr := s.SessionOwner(ctx, project, session)
		if readErr == nil && now.Epoch != owner.Epoch {
			return nil
		}
	}
	return err
}
