// Command fixture implements a small, offline Codex-shaped test executable.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run() error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	args := os.Args[1:]
	if audit := os.Getenv("CREW_FIXTURE_AUDIT"); audit != "" {
		f, err := os.OpenFile(audit, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
		if err != nil {
			return err
		}
		err = json.NewEncoder(f).Encode(struct {
			Program string   `json:"program"`
			Args    []string `json:"args"`
		}{self, args})
		f.Close()
		if err != nil {
			return err
		}
	}
	if len(args) == 1 && args[0] == "--version" {
		version, err := os.ReadFile(self + ".version")
		if err == nil {
			fmt.Print(string(version))
		}
		return err
	}
	if len(args) == 1 && args[0] == "fixture-child" {
		if err := os.WriteFile("child.pid", []byte(fmt.Sprint(os.Getpid())), 0600); err != nil {
			return err
		}
		for deadline := time.Now().Add(90 * time.Second); time.Now().Before(deadline); {
			if _, err := os.Stat("release"); err == nil {
				return nil
			}
			time.Sleep(100 * time.Millisecond)
		}
		return fmt.Errorf("fixture timed out waiting for release")
	}
	// Both the M0 and stop-capable adapters specify the same options in different orders.
	flags := flag.NewFlagSet("exec", flag.ContinueOnError)
	stream := flags.Bool("json", false, "structured events")
	skipGit := flags.Bool("skip-git-repo-check", false, "allow the temporary workspace")
	sandbox := flags.String("s", "", "execution mode")
	output := flags.String("o", "", "final output path")
	if len(args) != 8 || args[0] != "exec" || flags.Parse(args[1:]) != nil || !*stream || !*skipGit ||
		*sandbox != "read-only" || !filepath.IsAbs(*output) || flags.NArg() != 1 || flags.Arg(0) != "-" {
		return fmt.Errorf("unsupported fixture arguments: %q", args)
	}
	dir, err := os.Getwd()
	if err != nil {
		return err
	}
	prompt, err := io.ReadAll(os.Stdin)
	if err != nil {
		return err
	}
	child := exec.Command(self, "fixture-child")
	if err := child.Start(); err != nil {
		return err
	}
	enc := json.NewEncoder(os.Stdout)
	if err := enc.Encode(map[string]string{"type": "thread.started", "thread_id": "fixture-" + filepath.Base(dir)}); err != nil {
		return err
	}
	if err := child.Wait(); err != nil {
		return err
	}
	if err := os.WriteFile(*output, prompt, 0600); err != nil {
		return err
	}
	return enc.Encode(map[string]string{"type": "turn.completed"})
}
