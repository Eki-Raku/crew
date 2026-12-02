package execution

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

// A routine is preconfigured on the provider. Crew's body is input data to
// that routine. No chat endpoint, cancellation API or completion polling is assumed.
func triggerRoutine(r Request, emit func(string, string, string, int) error) error {
	if os.Getenv("CREW_GROKBOT_ROUTINE_ID") != r.RoutineID || r.RoutineID == "" {
		return failure("routine_not_configured")
	}
	endpoint, key := os.Getenv("CREW_GROKBOT_ROUTINE_URL"), os.Getenv("CREW_GROKBOT_ROUTINE_KEY")
	client := &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	return submitRoutine(r, endpoint, key, client, emit)
}
func submitRoutine(r Request, endpoint, key string, client *http.Client, emit func(string, string, string, int) error) error {
	if endpoint == "" || strings.TrimSpace(key) == "" {
		return failure("routine_not_configured")
	}
	u, err := url.Parse(endpoint)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Fragment != "" {
		return failure("invalid_routine_endpoint")
	}
	body, err := json.Marshal(map[string]string{"task_id": r.Task, "run_id": r.Run, "routine_id": r.RoutineID, "instruction": r.taskPrompt()})
	if err != nil {
		return err
	}
	req, err := http.NewRequest(http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return failure("invalid_routine_endpoint")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+key)
	resp, err := client.Do(req)
	if err != nil {
		// A lost response can mean the provider has already accepted the POST.
		return emit("grokbot.webhook", "acceptance_unknown", r.RoutineID, 0)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return failure("routine_rejected")
	}
	return emit("grokbot.webhook", "accepted", r.RoutineID, 0)
}
