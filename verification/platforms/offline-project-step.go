//go:build ignore

// Verification-only independent scheduler for a step already planned in the demonstration project.
package main

import (
	"context"
	"encoding/json"
	"log"
	"os"

	"crew.local/runtime/domain"
	"crew.local/runtime/projectrun"
)

func main() {
	store, err := domain.Open(os.Args[1])
	if err != nil {
		log.Fatal(err)
	}
	defer store.Close()
	var req json.RawMessage
	if err := json.NewDecoder(os.Stdin).Decode(&req); err != nil {
		log.Fatal(err)
	}
	response, err := projectrun.Dispatch(context.Background(), store, os.Args[1], "/usr/bin/crew-workbench", req)
	if err != nil {
		log.Fatal(err)
	}
	os.Stdout.Write(response)
}
