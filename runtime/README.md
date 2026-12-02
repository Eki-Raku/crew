# Crew M0 runtime

Go module for local application discovery, detached execution and observation. Build a long-lived worker executable with `go build -o .local/crew-runtime ./cmd/crew-runtime`. The GUI can import both packages directly and supply the absolute worker path when dispatching. Ship the worker next to the application.

## Discovery

`discovery.Scan(ctx)` returns four rows. `ScanWithPaths(ctx, selected)` prioritizes an absolute user-selected executable per ID. Otherwise the first executable on PATH wins, followed by known installation directories. Each probe calls only the local version command. A stale explicit choice stays visible as unavailable. Detection is independent of login and model access.

| ID | Official interface | Scope exercised |
| --- | --- | --- |
| codex | Codex CLI exec --json, -o and explicit resume subcommand | Version, fresh native thread, structured events, final text and detached delivery on macOS |
| antigravity | agy --print, --output-format stream-json, --conversation | Installed version and help. Execution, recovery and cancellation await a live trial. [Headless CLI](https://antigravity.google/docs/cli/headless/) |
| claude | claude --print, --output-format stream-json, --session-id, --resume | Installed version and help. Execution, recovery and cancellation await a live trial. [Claude Code CLI](https://code.claude.com/docs/en/cli-reference) |
| grokbot | Hosted Bot, optionally triggered by a configured routine webhook | Local desktop client detection on macOS. Cloud routine configuration, acceptance, completion, result retrieval and cancellation unverified. Grok Build is a separate coding product. [Bot](https://docs.x.ai/grok-bot/overview) · [Routine webhook](https://docs.x.ai/grok-bot/skills-routines-and-automations) |

## Execution and recovery

Pass a private, per-project absolute run root, a stable run ID, task ID, absolute workspace and prompt to `execution.Start`. Set `Request.Executable` to the selected Codex path for applications with a restricted PATH. M0 starts a new read-only Codex turn. Use a separate run root for each project. Store each observer's cursors in its own private per-project directory. One observer process owns that directory at a time.

Dispatch reserves the immutable request with an exclusive hard link; each host exclusively creates the journal before starting the upstream. Once scheduled, the host owns the upstream pipes and the previously requested local delivery. On receipt of the native session ID, a successful completed turn and process exit, the host links the final text into the local run inbox exactly once. This requires a local filesystem with hard link support. The prototype's inbox is a file delivery and has no external transport or Git merge operation. Process crashes between reservation and host creation stay launch_unconfirmed. Recovery reads evidence and will not automatically reissue such reservations.

`Poll` records the observer's last successful read. After application restart call `Reconnect` with the same two directories. It discovers all recorded runs, rebuilds their identity and last confirmed state, and persists the gap from the last poll to reconnection. Events keep source and host recording time. Native JSON events without an upstream timestamp have only their receipt time. Snapshot observation time records when the aggregate view was read. Intervening native activity without evidence stays unknown. Last confirmed state alone does not establish current process liveness.

The command line exposes scan, start (request JSON on stdin), watch, observe and reconnect. Startup uses no old Crew data or Python runtime. The verification script uses Python's standard library to drive real OS processes.

## Verification

From this module run:

```sh
go test ./...
go test -race ./...
go vet ./...
mkdir -p .local
go build -o .local/crew-runtime ./cmd/crew-runtime
.local/crew-runtime scan
python3 verification/live.py
```

The live check uses one new Codex session, a new empty workspace under ignored .local, and the native user's existing CLI authentication. It requests a fixed phrase without tools, kills the observer, waits for delivery with no aggregate process, reconnects from persisted data and redispatches the same identity to check replay protection. Generated evidence includes timestamps, native identity, PIDs and artifact path. Machine restart, worker death recovery, human takeover, explicit cancellation, hosted integrations, and review or merge workflows require separate validation.
