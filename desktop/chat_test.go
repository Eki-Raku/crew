package main

import "testing"

func TestConsecutiveManagementTurnsBindTheSameConversation(t *testing.T) {
	config := employeeConfig{Model: "selected", Channel: "bound", Harness: "codex", Duty: "manage"}
	a := managementRequest("manager", "first", "/test", "hello", "", config)
	b := managementRequest("manager", "second", "/test", "continue", "native-session", config)
	if a.Task != "" || b.Task != "" || a.ChatID != "manager" || a.ChatID != b.ChatID || a.Run == b.Run || b.ResumeSession != "native-session" || b.Model != config.Model || b.ChannelID != config.Channel {
		t.Fatal("management conversation lost its employee, configuration or turn identity")
	}
}
