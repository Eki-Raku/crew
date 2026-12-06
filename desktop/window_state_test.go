package main

import (
	"os"
	"testing"
)

func TestWindowSizeRoundTripAndClamp(t *testing.T) {
	root := t.TempDir()
	if got := loadWindowSize(root); got != (windowSize{defaultWindowWidth, defaultWindowHeight}) {
		t.Fatalf("default: %+v", got)
	}
	if err := saveWindowSize(root, windowSize{1500, 900}); err != nil {
		t.Fatal(err)
	}
	if got := loadWindowSize(root); got != (windowSize{1500, 900}) {
		t.Fatalf("round trip: %+v", got)
	}
	if got := clampWindowSize(windowSize{100, 100}); got != (windowSize{minWindowWidth, minWindowHeight}) {
		t.Fatalf("min clamp: %+v", got)
	}
	if got := clampWindowSize(windowSize{0, 500}); got != (windowSize{defaultWindowWidth, defaultWindowHeight}) {
		t.Fatalf("zero: %+v", got)
	}
	if got := clampWindowSize(windowSize{99999, 500}); got != (windowSize{defaultWindowWidth, defaultWindowHeight}) {
		t.Fatalf("huge: %+v", got)
	}
	if err := os.WriteFile(windowStatePath(root), []byte("{bad"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := loadWindowSize(root); got != (windowSize{defaultWindowWidth, defaultWindowHeight}) {
		t.Fatalf("corrupt: %+v", got)
	}
}
