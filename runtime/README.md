# Crew M0 runtime

Go module for local application discovery, detached execution and observation. Build a long-lived worker executable with `go build -o .local/crew-runtime ./cmd/crew-runtime`. The GUI can import both packages directly and supply the absolute worker path when dispatching. Ship the worker next to the application.

## Discovery

`discovery.Scan(ctx)` returns four rows. `ScanWithPaths(ctx, selected)` prioritizes an absolute user-selected executable per ID. Otherwise the first executable on PATH wins, followed by known installation directories. Each probe calls only the local version command. A stale explicit choice stays visible as unavailable. Detection is independent of login and model access.

| ID | Official interface | Scope exercised |
| --- | --- | --- |
| codex | Codex CLI exec --json, -o and explicit resume subcommand | Version, fresh native thread, structured events, final text and detached delivery on macOS |
| antigravity | agy --print, --output-format stream-json, --conversation | Fresh execution, scoped workspace, final result, explicit model, same-session native resume and Crew reconciliation exercised on macOS. Cancellation pending. [Headless CLI](https://antigravity.google/docs/cli/headless/) |
| claude | claude --print, --output-format stream-json, --session-id, --resume | Historical macOS account check: OAuth reported logged in, the default model returned HTTP 429, and sonnet and haiku returned model_not_found. On 2026-12-02 at 21:05:44 Taipei time, Crew `46585d5` and Claude Code 2.1.332 sent one generation request for `claude-haiku-5-5` through the configured relay. It returned `model_not_found`. No verification was issued, and no retry or continuation was attempted. Separately, installed Claude Code completed a model turn and resumed the same session against an isolated loopback service. Live cancellation remains unverified. [Claude Code CLI](https://code.claude.com/docs/en/cli-reference) |
| grokbot | Hosted Bot, optionally triggered by a configured routine webhook | Local desktop client detection on macOS. Dedicated routine acceptance path tested against local TLS fixtures only. Live routine credentials, completion, result retrieval and cancellation unverified. Grok Build is a separate coding product. [Bot](https://docs.x.ai/grok-bot/overview) · [Routine webhook](https://docs.x.ai/grok-bot/skills-routines-and-automations) |

On 2026-12-02, a single Sonnet 4.5 request through the previous relay yielded no verifiable receipt. After switching relays, both the service catalog and the installed Claude CLI listed `claude-sonnet-5-5`. At 21:23 Taipei time, a single Crew verification on `4939962` returned `server_auth_unverified` after about 35.5 seconds. Service-side completion remained unknown. No retry was attempted. The user provided a Claude Code 2.1.332 interactive screen showing a Sonnet 5.5 reply through the current relay. That confirms the interactive relay path. Crew still awaits a verifiable receipt from its non-interactive check.

## Execution and recovery

Pass a private, per-project absolute run root, a stable run ID, task ID, absolute workspace and prompt to `execution.Start`. Set `Request.Executable` to the selected Codex path for applications with a restricted PATH. Requests without a harness start a new read-only Codex turn. Local harness selections start new sessions. Use a separate run root for each project. Store each observer's cursors in its own private per-project directory. One observer process owns that directory at a time.

Dispatch reserves the immutable request with an exclusive hard link; each host exclusively creates the journal before starting the upstream. Once scheduled, the host owns the upstream pipes and the previously requested local delivery. On receipt of the native session ID, a successful completed turn and process exit, the host links the final text into the local run inbox exactly once. This requires a local filesystem with hard link support. The prototype's inbox is a file delivery and has no external transport or Git merge operation. Process crashes between reservation and host creation stay launch_unconfirmed. Recovery reads evidence and will not automatically reissue such reservations.

`Poll` records the observer's last successful read. After application restart call `Reconnect` with the same two directories. It discovers all recorded runs, rebuilds their identity and last confirmed state, and persists the gap from the last poll to reconnection. Events keep source and host recording time. Native JSON events without an upstream timestamp have only their receipt time. Snapshot observation time records when the aggregate view was read. Intervening native activity without evidence stays unknown. Last confirmed state alone does not establish current process liveness.

The command line exposes scan, start (request JSON on stdin), watch, observe and reconnect. The verification script uses Python's standard library to drive real OS processes.

## Upstream selection

A fixed employee supplies `harness`, `channel_id`, `model` and `duty_prompt` in its run request. Pass the request and its verified channel binding to `execution.ApplyBinding`. On success, pass the returned request to `execution.Start`. It pins the channel revision, executable path, version and fingerprint, and provider scope. `runner_id` and `provider_scope` scope the native identity returned in the snapshot. Use the same native login/profile that was verified for the selected local channel. Codex can also bind an existing named API or relay provider. Credentials stay in the native configuration and its environment. Model selection is explicit when supplied, and native model errors are surfaced. CLI discovery does not verify model entitlement.

Antigravity uses plan mode, sandbox and stream-json. Claude uses print mode with no built-in tools, strict MCP selection, and stream-json. Known terminal events must match the native session initialized in the selected workspace. A Claude result with is_error=true is a failure even when its subtype says success. Under either protocol, final text is committed only after native success and a clean process exit. `snapshot.failure.code` is a safe machine-readable cause. Examples include model_not_found, rate_limited, workspace_mismatch and upstream_launch_failed. Aggregate recovery reads recorded events. Native conversational resume, when inspected separately, uses an explicit ID from the new test session.

### Dedicated Grok Bot routine

Configure a webhook on the intended routine in Grok Bot desktop. Configure the worker environment privately with CREW_GROKBOT_ROUTINE_ID (a local nonsecret alias), CREW_GROKBOT_ROUTINE_URL and CREW_GROKBOT_ROUTINE_KEY from that one routine. Do not put the URL or key in a project request. Local CLI processes do not inherit these variables. The caller supplies the matching routine_id and harness=grokbot. The configured routine controls its own model. A per-call model override is rejected.

The worker sends one HTTPS POST with bearer authorization and Crew-defined JSON input (task_id, run_id, routine_id, instruction). Configure the routine to consume that input before enabling it. HTTP 200 records accepted with the routine alias. A non-200 response records routine_rejected. An uncertain network outcome records acceptance_unknown and is not replayed. Neither the routine alias nor Crew's run ID represents a native cloud execution ID. Completion requires independent evidence from the routine's Bot chat or a separately designed, authenticated, correlated result channel. This adapter does not consume a generic completion callback. Review the [official routine instructions](https://docs.x.ai/grok-bot/skills-routines-and-automations).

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


Additional macOS adapter checks use a new workspace containing Chinese characters and a space. Set --expected-error only when deliberately verifying a known upstream rejection.

```sh
python3 verification/adapters.py antigravity --model gemini-4-neon-high
python3 verification/adapters.py claude --model sonnet --expected-error model_not_found
```

## Channel verification and daily chat

Desktop resolves a detected executable and calls `ProbeChannel(ctx, Channel)`.
The supported subscription profile reference is `os-profile:native-default`
(or `os-profile:<app_id>-default`). Codex reads the native account and authenticated
rate-limit endpoint via its stdio app server; Antigravity reads account usage.
Both query their native model catalog separately. Unknown catalogs return nil.
For a configured Codex API or relay channel, use `codex-provider:<id>`. The
verifier checks the provider's authenticated model catalog. For Claude,
`ClaudeCandidates` reads the CLI catalog without sending a model request. The
user selects a candidate and clicks the verification button before
`VerifyClaudeModel` sends one potentially billable request. Connect or reverify
with the returned `candidate_scope` and selected `model_value`. Only a successful
response for the resolved model establishes access. A failed recheck preserves
the preceding verified revision.

Use chat_id and omit task for daily chat. Each submitted turn has an immutable
run and prompt; its response is the text artifact. For a subsequent turn use a
new run ID and the original native ID in resume_session. The worker verifies a
previously delivered binding in the same chat/workspace, native profile, channel,
model and duty configuration before sending input. Codex and Antigravity have native continuation evidence on macOS. Installed
Claude Code also passed continuation against an isolated service. A failed binding or unsupported harness
ends the new run with an explicit failure code. Concurrent input is rejected.
A surviving resume claim following worker death requires manual reconciliation.

```sh
python3 verification/chat.py codex
python3 verification/chat.py antigravity
```
