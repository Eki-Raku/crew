package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestManagementDutyUsesPositionPrompt(t *testing.T) {
	var w orgWorkspace
	if err := json.Unmarshal([]byte(`{
		"positions":[{"id":"position","level":"coordinator","prompt":"岗位职责"}],
		"employees":[{"id":"manager","position_id":"position","config":{"duty_prompt":"专属说明"}}]
	}`), &w); err != nil {
		t.Fatal(err)
	}
	manager, err := w.manager("manager")
	if err != nil {
		t.Fatal(err)
	}
	request := managementRequest("manager", "turn", "/test", "hello", "", manager.Config)
	if request.DutyPrompt != "岗位职责\n\n专属说明" || w.Employees[0].Config.Duty != "专属说明" {
		t.Fatalf("management request duty %q, saved employee duty %q", request.DutyPrompt, w.Employees[0].Config.Duty)
	}
}

func TestConsecutiveManagementTurnsBindTheSameConversation(t *testing.T) {
	config := employeeConfig{Model: "selected", Channel: "bound", Harness: "codex", Duty: "manage"}
	a := managementRequest("manager", "first", "/test", "hello", "", config)
	b := managementRequest("manager", "second", "/test", "continue", "native-session", config)
	if a.Task != "" || b.Task != "" || a.ChatID != "manager" || a.ChatID != b.ChatID || a.Run == b.Run || b.ResumeSession != "native-session" || b.Model != config.Model || b.ChannelID != config.Channel {
		t.Fatal("management conversation lost its employee, configuration or turn identity")
	}
}

func TestManagementBindingChangeHandsOffOnlyDeliveredTurns(t *testing.T) {
	old := employeeConfig{Model: "m1", Harness: "codex", Channel: "original", Duty: "organize"}
	turns := []ChatTurn{
		{Run: "r1", Session: "original-native", Config: old, Binding: "scope", ChannelRevision: 2, User: "first question", Reply: "confirmed answer", State: "delivered"},
		{Run: "r2", User: "failed attempt", Reply: "failed output", State: "failed"},
	}
	next := employeeConfig{Model: "m2", Harness: "antigravity", Channel: "next", Duty: "organize"}
	session, source, run, prompt := managementContinuation(turns, next, "scope2", 1, "coordinator", "new question")
	if session != "" || source != "original-native" || run != "r1" || !strings.Contains(prompt, "confirmed answer") || strings.Count(prompt, "new question") != 1 || strings.Contains(prompt, "failed output") {
		t.Fatal("invalid handoff")
	}
	turns = append(turns, ChatTurn{Run: "r3", Session: "new-native", State: "delivered", Binding: "scope2", ChannelRevision: 1, Config: next})
	session, source, _, prompt = managementContinuation(turns, next, "scope2", 1, "coordinator", "continue")
	if session != "new-native" || source != "" || prompt != "continue" {
		t.Fatal("same binding did not continue current native session")
	}
}
