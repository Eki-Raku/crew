package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
)

type employeeConfig struct {
	Model   string `json:"model"`
	Channel string `json:"channel_id"`
	Harness string `json:"harness"`
	Duty    string `json:"duty_prompt"`
}
type orgEmployee struct {
	Project  string         `json:"project_id"`
	ID       string         `json:"id"`
	Position string         `json:"position_id"`
	Config   employeeConfig `json:"config"`
	Archived bool           `json:"archived"`
}
type orgWorkspace struct {
	Employees []orgEmployee `json:"employees"`
	Positions []struct {
		ID     string `json:"id"`
		Level  string `json:"level"`
		Prompt string `json:"prompt"`
	} `json:"positions"`
	Channels []struct {
		ID         string   `json:"id"`
		App        string   `json:"app_id"`
		Enabled    bool     `json:"enabled"`
		Connection string   `json:"connection"`
		Models     []string `json:"models"`
	} `json:"channels"`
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

var safeEmployee = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)

func uid() (string, error) {
	var b [16]byte
	_, err := rand.Read(b[:])
	return hex.EncodeToString(b[:]), err
}

func writeJSON(path string, value any) error {
	b, err := json.Marshal(value)
	if err != nil {
		return err
	}
	if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".draft-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(b)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

func chatFolder(employee string) (string, error) {
	if !safeEmployee.MatchString(employee) {
		return "", errors.New("无效的员工标识")
	}
	root, err := machineRoot()
	return filepath.Join(root, "management", employee), err
}

func loadChat(dir string) ([]ChatTurn, error) {
	result := []ChatTurn{}
	path := filepath.Join(dir, "turns.json")
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return result, nil
	}
	if err != nil {
		return nil, err
	}
	if err = json.Unmarshal(b, &result); err != nil {
		return nil, err
	}
	if len(result) == 0 {
		return result, nil
	}
	t := &result[len(result)-1]
	if t.State == "delivered" || t.State == "failed" {
		return result, nil
	}
	s, err := execution.Observe(filepath.Join(dir, "runs"), t.Run, nil)
	if errors.Is(err, os.ErrNotExist) {
		t.State = "failed"
		t.Detail = "没有找到已登记的原生派发。"
		return result, writeJSON(path, result)
	}
	if err != nil {
		return nil, err
	}
	changed := s.State != t.State || s.Session != t.Session
	t.State = s.State
	t.Session = s.Session
	if s.State == "failed" && s.Failure != nil {
		t.Detail = s.Failure.Code
	}
	if s.Artifact != "" {
		b, err = os.ReadFile(s.Artifact)
		if err != nil {
			return nil, err
		}
		t.Reply = string(b)
	}
	if changed {
		err = writeJSON(path, result)
	}
	return result, err
}

func (d *Desktop) ManagementChat(employee string) ([]ChatTurn, error) {
	d.chats.Lock()
	defer d.chats.Unlock()
	dir, err := chatFolder(employee)
	if err != nil {
		return nil, err
	}
	return loadChat(dir)
}

func (d *Desktop) workspace() (orgWorkspace, error) {
	var out struct {
		OK   bool         `json:"ok"`
		Data orgWorkspace `json:"data"`
	}
	id, err := uid()
	if err != nil {
		return out.Data, err
	}
	response, err := d.CallOrganization(fmt.Sprintf(`{"version":"crew.v1","kind":"request","request_id":"%s","op":"workspace.read","data":{}}`, id))
	if err != nil {
		return out.Data, err
	}
	if err = json.Unmarshal([]byte(response), &out); err != nil {
		return out.Data, err
	}
	if !out.OK {
		return out.Data, errors.New("无法读取组织")
	}
	return out.Data, nil
}

func (w orgWorkspace) manager(employee string) (orgEmployee, error) {
	for _, e := range w.Employees {
		if e.ID != employee || e.Archived {
			continue
		}
		for _, p := range w.Positions {
			if p.ID == e.Position && (p.Level == "controller" || p.Level == "coordinator") {
				e.Config.Duty = domain.EffectiveDuty(p.Prompt, e.Config.Duty)
				return e, nil
			}
		}
	}
	return orgEmployee{}, errors.New("仅已配置的管理岗位可使用日常对话")
}

const guidance = "你正在 Crew 的首次使用对话中。只通过文本沟通，不调用工具。先询问工作模式；工作模式已知后，根据可用渠道讨论是否需要补充渠道，并给出团队建议。具体工作目标在项目和员工回显后询问。回复一个 JSON 对象，message 是自然中文对话。如果已经掌握工作模式，还应给出 work_mode 字符串及 roles 数组，第一项 level 为 coordinator，其余为 executor；每项有 position、name、duty、model、channel_id、level 字符串。岗位配置只能使用已验证渠道和可见模型。用户负责确认、修改、选择场景。"

func (d *Desktop) SendManagement(employee, message string, onboarding bool) ([]ChatTurn, error) {
	d.chats.Lock()
	defer d.chats.Unlock()
	if strings.TrimSpace(message) == "" || len(message) > 16000 {
		return nil, errors.New("请输入有效消息")
	}
	dir, err := chatFolder(employee)
	if err != nil {
		return nil, err
	}
	w, err := d.workspace()
	if err != nil {
		return nil, err
	}
	e, err := w.manager(employee)
	if err != nil {
		return nil, err
	}
	c := e.Config
	valid := false
	for _, v := range w.Channels {
		if v.ID == c.Channel && v.App == c.Harness && v.Enabled && v.Connection == "verified" && slices.Contains(v.Models, c.Model) {
			valid = true
			break
		}
	}
	if !valid {
		return nil, errors.New("员工绑定的渠道当前不可用")
	}
	if c.Harness != "codex" && c.Harness != "antigravity" && c.Harness != "claude" {
		return nil, errors.New("此上游尚未验证连续管理对话")
	}
	turns, err := loadChat(dir)
	if err != nil {
		return nil, err
	}
	channel, err := d.boundRoute(c.Channel, c.Harness, c.Model)
	if err != nil {
		return nil, err
	}
	if len(turns) > 0 {
		previous := turns[len(turns)-1]
		if previous.State != "failed" && previous.State != "delivered" {
			return nil, errors.New("上一轮仍在等待原生回执")
		}
	}
	id, err := uid()
	if err != nil {
		return nil, err
	}
	workspace := filepath.Join(dir, "workspace")
	if err = os.MkdirAll(workspace, 0700); err != nil {
		return nil, err
	}
	prompt := message
	if onboarding {
		channels, _ := json.Marshal(w.Channels)
		prompt = guidance + "\n总控当前模型：" + c.Model + "，渠道：" + c.Channel + "。\n渠道目录：" + string(channels) + "\n用户：" + message
	}
	session, source, sourceRun, prompt := managementContinuation(turns, c, channel.ProviderScope, channel.Revision, employee, prompt)
	req := managementRequest(employee, id, workspace, prompt, session, c)
	req, err = execution.ApplyBinding(req, channel)
	if err != nil {
		return nil, err
	}
	worker, err := os.Executable()
	if err != nil {
		return nil, err
	}
	turns = append(turns, ChatTurn{Run: req.Run, User: message, HandoffFrom: source, HandoffRun: sourceRun, State: "launch_unconfirmed", Config: c, Binding: channel.ProviderScope, ChannelRevision: channel.Revision})
	path := filepath.Join(dir, "turns.json")
	if err = writeJSON(path, turns); err != nil {
		return nil, err
	}
	if err = execution.Start(filepath.Join(dir, "runs"), worker, req); err != nil {
		return turns, err
	}
	return turns, nil
}

// A changed binding starts a fresh native session with only this employee's
// delivered user/assistant exchanges. The stored turn keeps the original message.
func managementContinuation(turns []ChatTurn, cfg employeeConfig, binding string, revision int, employee, message string) (session, source, sourceRun, prompt string) {
	for i := len(turns) - 1; i >= 0; i-- {
		old := turns[i]
		if old.State != "delivered" {
			continue
		}
		if old.Session != "" && old.Config == cfg && old.Binding == binding && old.ChannelRevision == revision {
			return old.Session, "", "", message
		}
		type exchange struct {
			Run     string `json:"run"`
			Session string `json:"session,omitempty"`
			Channel string `json:"channel"`
			Model   string `json:"model"`
			User    string `json:"user"`
			Reply   string `json:"assistant"`
		}
		entries := make([]exchange, 0, i+1)
		for _, turn := range turns[:i+1] {
			if turn.State == "delivered" {
				entries = append(entries, exchange{turn.Run, turn.Session, turn.Config.Channel, turn.Config.Model, turn.User, turn.Reply})
			}
		}
		history, _ := json.Marshal(entries)
		prompt = "以下是员工 " + employee + " 在 Crew 中已完成的管理对话，供新会话衔接。每条记录标明原渠道、模型、用户发言和回复。\n" + string(history) + "\n本轮消息：\n" + message
		return "", old.Session, old.Run, prompt
	}
	return "", "", "", message
}

// ChatID identifies the conversation across turns. Run identifies one delivery.
func managementRequest(employee, id, workspace, prompt, session string, c employeeConfig) execution.Request {
	return execution.Request{
		ChatID: employee, Run: "turn-" + id, Workspace: workspace, Prompt: prompt,
		DutyPrompt: c.Duty, Model: c.Model, ChannelID: c.Channel, Harness: c.Harness,
		RunnerID: "desktop-local", ResumeSession: session,
	}
}
