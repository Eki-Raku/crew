// Package nativeenv prevents routine credentials being inherited by local CLIs.
package nativeenv

import (
	"os"
	"strings"
)

func ForCLI() []string {
	var env []string
	for _, v := range os.Environ() {
		name, _, _ := strings.Cut(v, "=")
		if !strings.HasPrefix(strings.ToUpper(name), "CREW_GROKBOT_ROUTINE_") {
			env = append(env, v)
		}
	}
	return env
}
