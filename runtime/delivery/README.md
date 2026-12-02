# Offline delivery

Use a private machine directory for plans and sign-offs, outside upstream workspaces. The local runner bridge is the trusted receipt ingress. A signed-off project or review result must already exist in its issuing system. This package snapshots evidence and checks actor, candidate, plan revision, receipt identity and source sequence. The domain assigns the project sequence. Per-plan step orders have deterministic IDs and are distinct from sign-offs.

A plan pins project, execution, task revision, objective, acceptance criteria, worktree, work branch, target branch, target-before commit, expected artifact path, developer, optional reviewer and acceptance signer. A missing reviewer selects the developer as the reviewer. Use execution.AttachControl on the private plan root and supply the configured developer and reviewer channels to use SQLite admission. The runner keeps only a pointer to the machine store. Ownership, epochs and channel or employee status come from that store.

Schedule before the work starts. Supply independent work, review and acceptance receipts with the same candidate. Complete verify_target only after the target check has actually run. A rejected gate requires a new plan revision and renewed evidence. A detached delivery host processes the plan across aggregator exits. On runner restart, delivery-resume reclaims its OS lock and reconciles Git's transaction marker. Observers inspect the plan without launching work.

The Git operation supports a local fast-forward to an available target branch. The runner captures filesystem identities and obtains a Git-native worktree reservation. A Git ref transaction verifies the candidate branch and old target and commits the exact target and plan marker together. The update runs against a pinned directory object. Existing target checkouts, changed identities, dirty evidence, moved refs, non-fast-forward candidates and uncertain transactions remain explicit states. The worker does not release other checkouts. Windows Git mutation awaits a supported directory-identity pin. No push or release step runs.

Commands with JSON input read stdin:

```
crew-runtime delivery-schedule ROOT
crew-runtime delivery-receive ROOT
crew-runtime delivery-status ROOT PLAN
crew-runtime delivery-resume ROOT PLAN
crew-runtime attach-control RUN_ROOT MACHINE_DIR
crew-runtime stop RUN_ROOT
crew-runtime reconcile-handback RUN_ROOT RUN COMMAND EVIDENCE_ID OWNER_EPOCH
```

On macOS/Linux stop uses the live worker's owned process group. A durable request and observed signal exit produce separate evidence. Remote routine stop and Windows descendant termination require provider/platform support. For supported Codex handback, the worker verifies the original native session transcript, completed output, workspace and local artifact. Missing evidence or a changed manual result remains unresolved. The domain owns the user's explicit takeover/handback command and any transition back to automation.

From runtime/, build with `go build -o .local/crew-runtime ./cmd/crew-runtime`, run `go test -race ./...` and `python3 delivery/live.py`. The script creates a separate repository and exercises real Git and detached workers with explicit fixture signers. Its evidence describes a test project only.
