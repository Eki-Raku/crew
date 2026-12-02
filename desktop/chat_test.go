package main

import (
	"strings"
	"testing"
)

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
