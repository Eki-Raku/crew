package projectdata

import (
	"context"
	"crew.local/runtime/domain"
	"encoding/json"
	"errors"
)

func Read(ctx context.Context, s *domain.Store, op string, data any, out any) error {
	req, _ := json.Marshal(map[string]any{"version": "crew.v1", "kind": "request", "request_id": "read-" + op, "op": op, "data": data})
	raw, err := s.Call(ctx, req)
	if err != nil {
		return err
	}
	var env struct {
		OK   bool
		Data json.RawMessage
	}
	if err = json.Unmarshal(raw, &env); err != nil {
		return err
	}
	if !env.OK {
		return errors.New("domain view unavailable")
	}
	return json.Unmarshal(env.Data, out)
}

type ProjectView struct {
	Project struct {
		ID       string
		Material string `json:"material_root"`
	}
	Executions []struct {
		ID, State string
		Runner    *string `json:"runner_id"`
	}
	Artifacts []struct {
		Run              string `json:"execution_id"`
		ID               string `json:"artifact_id"`
		Locator, Version string
	}
}

func View(ctx context.Context, store *domain.Store, project string) (ProjectView, error) {
	var v ProjectView
	err := Read(ctx, store, "project.read", map[string]string{"project_id": project}, &v)
	if err == nil && v.Project.ID != project {
		err = errors.New("project identity mismatch")
	}
	return v, err
}
