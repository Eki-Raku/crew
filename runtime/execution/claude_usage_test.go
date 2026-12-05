package execution

import (
	"bufio"
	"encoding/json"
	"os"
	"testing"
)

func TestClaudeResultUsageShapes(t *testing.T) {
	f, err := os.Open("testdata/claude-result-2.1.x.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for i, number := range []int{1, 1, 2} {
		var e nativeEvent
		if !sc.Scan() || json.Unmarshal(sc.Bytes(), &e) != nil {
			t.Fatalf("invalid fixture line %d", i+1)
		}
		models := claudeResultModels(e, "fixture-primary")
		if len(models) != number {
			t.Fatalf("line %d: %+v", i+1, models)
		}
		main := models[number-1]
		if main.Model != "fixture-primary" || main.Input == nil || *main.Input != 11 ||
			main.Output == nil || *main.Output != 7 || main.CacheRead == nil || *main.CacheRead != 0 ||
			main.CacheWrite == nil || *main.CacheWrite != 2 {
			t.Fatalf("line %d: incorrect result breakdown: %+v", i+1, main)
		}
		if number == 2 {
			extra := models[0]
			if extra.Model != "fixture-extra" || extra.Input == nil || *extra.Input != 4 ||
				extra.Output == nil || *extra.Output != 3 || extra.CacheRead == nil || *extra.CacheRead != 9 || extra.CacheWrite != nil {
				t.Fatalf("incorrect secondary breakdown: %+v", extra)
			}
		}
	}
}
