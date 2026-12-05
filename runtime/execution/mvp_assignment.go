package execution

import (
	"context"
	"encoding/json"
	"path/filepath"
	"time"

	"crew.local/runtime/domain"
	"crew.local/runtime/internal/projectdata"
)

func runMVPAssignment(ctx context.Context, root, dir, program string, r Request, in domain.DispatchIntent,
	store *domain.Store, emit func(string, string, string, int) error) error {
	confirmation, err := json.Marshal(domain.MVPAssignmentOutput{Claim: *in.MVPAssignment})
	if err != nil {
		return err
	}
	workPrompt := r.Prompt
	claim := r
	claim.Prompt = workPrompt + "\n\n这是派单领取阶段。核对你收到的范围，只回复下方身份 JSON。此阶段无需运行命令、调用工具或撰写报告。\n" + string(confirmation)
	claimPath := filepath.Join(dir, "claim.txt")
	first, complete, err := runLocalTurn(ctx, root, dir, program, claimPath, "stderr", claim, store, true, emit)
	if err != nil || !complete {
		return err
	}
	ok, err := projectdata.ArchiveAcknowledgement(ctx, store, in.ProjectID, in.ExecutionID, first.session, claimPath, time.Now().UTC())
	if err != nil {
		return err
	}
	if !ok {
		return failure("employee_claim_unconfirmed")
	}
	if err := emit("host", "employee_claimed", "", 0); err != nil {
		return err
	}
	stopped, err := stopAt(dir)
	if err != nil {
		return err
	}
	if stopped != nil {
		return emit("host", "stopped", stopped.Command, 0)
	}
	r.ResumeSession = first.session
	r.Prompt = workPrompt + "\n\n现在完成这项已领取的分工，只通过最终回复交付实际成果。若上下文中已有本地材料快照，请直接使用该快照。"
	_, complete, err = runLocalTurn(ctx, root, dir, program, filepath.Join(dir, "final.txt"), "work-stderr", r, store, false, emit)
	if err != nil || !complete {
		return err
	}
	return publishLocalDelivery(dir, emit)
}
