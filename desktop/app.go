package main

import (
	"crew.local/desktop/internal/mvp"
	"crew.local/runtime/discovery"
	"crew.local/runtime/execution"
	"crew.local/runtime/projectrun"
)

// Desktop is the Wails binding. Its method and model names are part of the frontend API.
type Desktop struct {
	service mvp.Service
}

// Keep the Wails models in package main, including ChatTurn's nested config.
type employeeConfig struct {
	Model   string `json:"model"`
	Channel string `json:"channel_id"`
	Harness string `json:"harness"`
	Duty    string `json:"duty_prompt"`
}

type ChatTurn struct {
	Run         string `json:"run"`
	User        string `json:"user"`
	Reply       string `json:"reply,omitempty"`
	Session     string `json:"session,omitempty"`
	State       string `json:"state"`
	HandoffFrom string `json:"handoff_from,omitempty"`
	HandoffRun  string `json:"handoff_run,omitempty"`
	Detail      string `json:"detail,omitempty"`
	// Keep the binding used for this native turn so configuration changes cannot
	// accidentally resume an earlier conversation under another identity.
	Config          employeeConfig `json:"config"`
	ChannelRevision int            `json:"channel_revision,omitempty"`
	Binding         string         `json:"binding,omitempty"`
}

type TaskView struct {
	NativeAvailable bool               `json:"nativeAvailable"`
	Snapshot        execution.Snapshot `json:"snapshot"`
	Preview         string             `json:"preview"`
}

type ClaudeCandidateList struct {
	Connection     string                           `json:"connection"`
	AuthMethod     string                           `json:"auth_method,omitempty"`
	CandidateScope string                           `json:"candidate_scope,omitempty"`
	Candidates     []execution.ClaudeModelCandidate `json:"candidates"`
	Reason         string                           `json:"reason,omitempty"`
}

func (d *Desktop) ScanApplications() []discovery.Application {
	return d.service.ScanApplications()
}

func (d *Desktop) CallMVP(raw string) (string, error) {
	return d.service.CallMVP(raw)
}

func (d *Desktop) PickMVPBrief() (string, error) {
	return d.service.PickMVPBrief()
}

func (d *Desktop) OpenMVPProjectDirectory(projectID string) error {
	return d.service.OpenMVPProjectDirectory(projectID)
}

func (d *Desktop) CallOrganization(request string) (string, error) {
	return d.service.CallOrganization(request)
}

func (d *Desktop) PickProjectDirectory() (string, error) {
	return d.service.PickProjectDirectory()
}

func (d *Desktop) ReadSetupDraft() (string, error) {
	return d.service.ReadSetupDraft()
}

func (d *Desktop) SaveSetupDraft(raw string) error {
	return d.service.SaveSetupDraft(raw)
}

func (d *Desktop) ManagementChat(employee string) ([]ChatTurn, error) {
	turns, err := d.service.ManagementChat(employee)
	return desktopChatTurns(turns), err
}

func (d *Desktop) SendManagement(employee, message string, onboarding bool) ([]ChatTurn, error) {
	turns, err := d.service.SendManagement(employee, message, onboarding)
	return desktopChatTurns(turns), err
}

func (d *Desktop) DispatchProject(request string) (string, error) {
	return d.service.DispatchProject(request)
}

func (d *Desktop) StopProject(request string) (string, error) {
	return d.service.StopProject(request)
}

func (d *Desktop) ProjectArtifact(project, execution, id string) (string, error) {
	return d.service.ProjectArtifact(project, execution, id)
}

func (d *Desktop) RecordProjectAcceptance(decision projectrun.AcceptanceDecision) error {
	return d.service.RecordProjectAcceptance(decision)
}

func (d *Desktop) ProjectGitBranches(project, root string) ([]projectrun.GitBranch, error) {
	return d.service.ProjectGitBranches(project, root)
}

func (d *Desktop) PlanProjectGit(request string) (string, error) {
	return d.service.PlanProjectGit(request)
}

func (d *Desktop) OpenProjectNativeSession(project, employee, run, session string, confirmClosed bool) error {
	return d.service.OpenProjectNativeSession(project, employee, run, session, confirmClosed)
}

func (d *Desktop) SelectApplication(id string) (bool, error) {
	return d.service.SelectApplication(id)
}

func (d *Desktop) OpenTerminal() error {
	return d.service.OpenTerminal()
}

func (d *Desktop) StartTask(prompt string) (*TaskView, error) {
	v, err := d.service.StartTask(prompt)
	return (*TaskView)(v), err
}

func (d *Desktop) CurrentTask() (*TaskView, error) {
	v, err := d.service.CurrentTask()
	return (*TaskView)(v), err
}

func (d *Desktop) ClaudeModelCandidates(channelID, kind, credentialRef string) (ClaudeCandidateList, error) {
	v, err := d.service.ClaudeModelCandidates(channelID, kind, credentialRef)
	return ClaudeCandidateList(v), err
}

func desktopChatTurns(turns []mvp.ChatTurn) []ChatTurn {
	if turns == nil {
		return nil
	}
	result := make([]ChatTurn, len(turns))
	for i, turn := range turns {
		result[i] = ChatTurn{
			Run:             turn.Run,
			User:            turn.User,
			Reply:           turn.Reply,
			Session:         turn.Session,
			State:           turn.State,
			HandoffFrom:     turn.HandoffFrom,
			HandoffRun:      turn.HandoffRun,
			Detail:          turn.Detail,
			Config:          employeeConfig(turn.Config),
			ChannelRevision: turn.ChannelRevision,
			Binding:         turn.Binding,
		}
	}
	return result
}
