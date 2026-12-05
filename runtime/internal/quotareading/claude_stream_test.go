package quotareading

import (
	"bufio"
	"math"
	"os"
	"testing"
)

func TestClaudeStreamRateLimits(t *testing.T) {
	f, err := os.Open("testdata/claude-stream-json-2.1.x.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	type reading struct {
		id, label, reset string
		remaining        float64
	}
	want := [][]reading{
		{{"five_hour", "five_hour", "2026-07-02T05:00:00Z", .75}, {"seven_day", "seven_day", "2026-07-09T00:00:00.123Z", .75}},
		{{"other", "fixture_custom", "", .5}, {"seven_day_opus", "seven_day_opus", "2026-07-09T04:00:00Z", .25}, {"other", "", "", .5}},
		{{"seven_day_sonnet", "seven_day_sonnet", "2026-07-09T00:00:00Z", 0}},
		{{"five_hour", "five_hour", "", 1}},
		{{"seven_day", "seven_day", "", .8}},
		{{"seven_day", "seven_day", "", .68}},
		nil, nil, nil, nil, nil,
	}
	scan := bufio.NewScanner(f)
	for i, expected := range want {
		if !scan.Scan() {
			t.Fatalf("missing fixture line %d", i+1)
		}
		got, tagged := ClaudeStream(scan.Bytes(), "fixture-native")
		if len(got) != len(expected) || tagged != (i < 9) {
			t.Fatalf("line %d: %+v, tagged %v", i+1, got, tagged)
		}
		for j, w := range got {
			reset := ""
			if w.Reset != nil {
				reset = w.Reset.UTC().Format("2006-01-02T15:04:05.999999999Z")
			}
			want := expected[j]
			if w.ID != want.id || (want.label != "" && w.Label != want.label) || reset != want.reset || math.Abs(w.Remaining-want.remaining) > 1e-12 ||
				w.ID == "other" && (w.Group == "" || w.Label == "sk-fake-meter-secret") {
				t.Fatalf("line %d: %+v reset %s, want %+v", i+1, w, reset, want)
			}
		}
	}
	if scan.Scan() || scan.Err() != nil {
		t.Fatalf("unexpected fixture remainder: %v", scan.Err())
	}
}
