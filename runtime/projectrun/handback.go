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
	var e envelope
	var in struct {
		Project string `json:"project_id"`
		Session string `json:"session_id"`
	}
	if json.Unmarshal(request, &e) != nil || e.Op != "session.handback" || json.Unmarshal(e.Data, &in) != nil {
		return nil, errors.New("session.handback required")
	}
	response, err := s.Call(ctx, request)
	if err != nil || json.Unmarshal(response, &e) != nil || !e.OK {
		return response, err
	}
	return response, consumeSessionHandback(ctx, s, rootFor(machine, in.Project), in.Project, in.Session)
}

func consumeSessionHandback(ctx context.Context, s *domain.Store, root, project, session string) error {
	owner, err := s.SessionOwner(ctx, project, session)
	if err != nil || owner.Owner != "reconciling" {
		return err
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
