---
name: crew
description: Manage local project roles, host routing, task handoffs, session recovery, and legacy role exports.
---

# Crew

Run the plugin's bundled `bin/crew` with Python 3.11+. Use the project working directory or an explicit project ID. Keep task, attempt, role and native session IDs distinct. Names and avatars can change.

## Working with the person coordinating the project

- **“现在有什么要我处理？”** Resolve the current project and read its open tasks. Follow pagination before reporting that nothing needs attention. Lead with decisions assigned to the user, including sign-off or an unresolved run. For each one, give the task name, what the last participant verified, and the decision the user can take. Fetch the task detail when the list does not contain the evidence. If everything is in someone else's hands, say who is working and what is expected next.
- **“把这个交给合适的人。”** Use the goal and acceptance criteria already in the conversation. Check the project route, then look for an eligible member and their available session. Reuse the exact conversation when the choice is unambiguous. If there is a real choice, describe the people or sessions by name, responsibility and recent work. A role name alone does not establish a session binding.
- **“上次做到哪了？”** Start with the latest meaningful progress or review, the outstanding blocker, and the next action. Use the task's delivery evidence and timestamp so the user can check it. When asked to open a conversation, target the relevant attempt, including the reviewer after a handoff. Report whether Crew focused a window, requested a new terminal or could only locate the session.

## Shared workspace

1. Use `project resolve` or `project list` to select a project. Register a new project explicitly. Check `workspace status` before switching a legacy installation.
2. Inspect project roles with `role list --project-id ID`. Preview the route for the task type with `route explain`. Resolve the intended role and session within that project. A bot, application or CLI conversation can coordinate.
3. Submit a goal and acceptance criteria using `task create`. Record durable authorizations in its structured scope. Use stable request IDs on retries, and the current revision on task mutations. When a revision conflicts, read the current task before retrying.
4. Bind an existing native session by exact ID with `session bind`. A plain `task dispatch` records the assignment. Use `task dispatch --launch` to ask the host to run it. For an existing task, preview a new session’s opening message with `session start`. Executing `session start --execute`, submitting the Web form, or confirming the TUI preview requests that the local CLI start the session and send that message. Obtain user authorization for either launch, as both may use model quota or incur charges. If the preview returns `can_execute=false`, report its `reason` and `error_code` (for example, `HOST_DISABLED`) and stop. Even after confirmation, launch depends on the current ticket, project, role, route, installation capabilities and identity of the working directory.
5. On resume, compression or a role change, read the active recovery packet with `task recover`. Keep the latest policy revision for delivery. Submit evidence and use the selected workflow for review and final acceptance. Consult `task events` to distinguish host observations, worker reports and user decisions.
6. Use `dashboard` or `tui` for project management. A task avatar targets that task's conversation. Report limited host capabilities or missing evidence as displayed.

### When a request loses its reply

Run `bin/crew session ticket-list --project-id P` to find unsettled tickets. Read the original with `bin/crew session ticket-status --project-id P --kind start --ticket-id S`. Use the returned `start_id` for start, `attempt_id` for launch, or `open_id` for open, with the matching kind. Both queries are read-only. A ticket records the request. Check the native receipt for a reply, the run outcome for first-turn completion, and usage records for charges.

Replaying identical inputs under the same request ID keeps the original start or launch ticket. Only authorized, unconsumed work can be woken. Consumed messages stay consumed. An open replay reads the recorded result without opening or focusing a window again. A legacy open receipt without an `open_id` returns an unknown outcome and location information. Changing inputs under the same key yields `REQUEST_CONFLICT`. While the outcome is unknown, retain the reservation and investigate the original target. Never change keys to resend.

For a manual decision, supply `--project-id`, `--kind`, `--ticket-id`, the current `--expected-revision` from status, and a stable `--request-id` for that decision. Include the matching Crew `--session-id` for a bound ticket.

- Use `bin/crew session ticket-wake` only for an unconsumed start or launch with complete pending input and verifiable authorization.
- Use `bin/crew session ticket-cancel` with `--reason` only after confirming the ticket was never consumed.
- Use `bin/crew session ticket-reconcile` with `--reason`, `--disposition` and structured `--evidence`. Record the verified native target, verification method, worker disposition and observed outcome. Choose `not_started` only when established. If the host may have started, verify it has stopped before recording `stopped`.

Use `<command> --help` for parameters. Use argument arrays when invoking the CLI from an application. Keep credentials and raw conversation transcripts out of task evidence.

## Legacy projects

`preflight`, `init`, `export`, `context` and Codex `workflow` support existing installations. Use the host-specific CLI and project path emitted by the plugin hook. Inspect `crew workspace migrate` before switching stores. For old RolePilot role files use `crew migrate`.

In a project still using Codex native workflows, prepare each assignment with `workflow dispatch` and pass its returned agent type, task name and marked message to the host. Observe native receipts, record delivery and arrange an independent review before finishing. Use `workflow report` for evidence. A pending or unavailable host observation requires reconciliation before another dispatch.
