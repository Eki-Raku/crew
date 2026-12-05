package projectrun

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"unicode/utf8"

	"crew.local/runtime/domain"
)

func CallMVP(ctx context.Context, s *domain.Store, machine, worker string, req domain.MVPRequest, resolve domain.MVPExecutable) (domain.MVPReply, error) {
	var a struct {
		Project  string `json:"project_id"`
		Task     string `json:"task_id"`
		Run      string `json:"execution_id"`
		Artifact string `json:"artifact_id"`
	}
	if json.Unmarshal(req.Data, &a) != nil {
		return domain.MVPFailure("invalid_request", "工作台请求参数格式无效。"), nil
	}
	if req.Op == "artifact.read" || req.Op == "task.review" {
		var candidate struct {
			Version string `json:"version"`
		}
		if json.Unmarshal(req.Data, &candidate) != nil {
			return domain.MVPFailure("invalid_request", "产物版本格式无效。"), nil
		}
		binding, found, err := s.MVPArtifact(ctx, a.Project, a.Task, a.Run, a.Artifact)
		if err != nil {
			return domain.MVPReply{}, err
		}
		if !found {
			return domain.MVPFailure("not_found", "找不到此任务的产物。"), nil
		}
		if req.Op == "task.review" && candidate.Version != binding.Version {
			return domain.MVPFailure("conflict", "产物版本已变化，请重新查看后验收。"), nil
		}
		content, err := ReadArtifact(ctx, s, a.Project, a.Run, a.Artifact)
		if err != nil || !utf8.Valid(content) {
			return domain.MVPFailure("unavailable", "产物不可读或与登记版本不一致。"), nil
		}
		if req.Op == "artifact.read" {
			return domain.MVPReply{OK: true, Data: map[string]any{"text": string(content),
				"artifact": map[string]string{"id": binding.ArtifactID, "version": binding.Version}}}, nil
		}
	}
	history := req.Op == "task.events.read"
	if req.Op == "project.read" || req.Op == "case.read" || history {
		reconcileMVP(ctx, s, machine, a.Project, history)
	}
	reply, err := s.CallMVP(ctx, req, resolve)
	if err != nil || !reply.OK {
		return reply, err
	}
	switch req.Op {
	case "task.dispatch", "case.message", "case.dispatch":
	default:
		return reply, nil
	}
	raw, err := json.Marshal(reply.Data)
	if err != nil {
		return domain.MVPReply{}, err
	}
	var receipt struct {
		Case        string                        `json:"case_id"`
		Run         string                        `json:"execution_id"`
		Assignments []domain.MVPAssignmentReceipt `json:"assignments"`
	}
	if err := json.Unmarshal(raw, &receipt); err != nil {
		return domain.MVPReply{}, err
	}
	if receipt.Run != "" {
		if err := stageMVP(ctx, s, machine, worker, a.Project, receipt.Run); err != nil {
			return domain.MVPFailure("launch_unconfirmed", "执行请求已保留，独立进程暂未确认启动。请回读当前执行。"), nil
		}
	}
	for i := range receipt.Assignments {
		item := &receipt.Assignments[i]
		if item.Run == "" {
			continue
		}
		if err := stageMVP(ctx, s, machine, worker, a.Project, item.Run); err != nil {
			item.Error = &domain.MVPProblem{Code: "launch_unconfirmed", Message: "执行已保留，独立进程暂未确认启动。"}
		}
	}
	if req.Op == "case.dispatch" {
		reply.Data = receipt
	}
	return reply, nil
}

func reconcileMVP(ctx context.Context, s *domain.Store, machine, project string, history bool) {
	runs, err := s.MVPUnsettledExecutions(ctx, project)
	if err != nil {
		log.Printf("MVP 对账读取失败：%v", err)
		return
	}
	root := rootFor(machine, project)
	for _, run := range runs {
		if err := syncRun(ctx, s, root, run, history, false); err != nil && !errors.Is(err, os.ErrNotExist) {
			log.Printf("MVP 执行 %s 对账异常：%v", run, err)
		}
	}
}

func stageMVP(ctx context.Context, s *domain.Store, machine, worker, project, run string) error {
	active, err := s.MVPExecutionActive(ctx, project, run)
	if err != nil || !active {
		return err
	}
	err = stage(ctx, s, machine, worker, project, run)
	if err == nil {
		return nil
	}
	// If no host request was written, its worker cannot have started. Leave
	// any existing request for the existing once-only host/recovery protocol.
	_, statErr := os.Stat(filepath.Join(rootFor(machine, project), run, "request.json"))
	if errors.Is(statErr, os.ErrNotExist) {
		return errors.Join(err, s.FailMVPBeforeStage(ctx, project, run))
	}
	return err
}
