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
4. Bind an existing native session by exact ID with `session bind`. A plain `task dispatch` records the assignment. Use `task dispatch --launch` to ask the host to run it. For an existing task, preview a new session’s opening message with `session start`. Executing `session start --execute`, submitting the Web form, or confirming the TUI preview requests that the local CLI start the session and send that message. Obtain user authorization for either launch, as both may use model quota or incur charges. If the outcome is unclear, check the original ticket and host receipt before retrying.
5. On resume, compression or a role change, read the active recovery packet with `task recover`. Keep the latest policy revision for delivery. Submit evidence and use the selected workflow for review and final acceptance. Consult `task events` to distinguish host observations, worker reports and user decisions.
6. Use `dashboard` or `tui` for project management. A task avatar targets that task's conversation. Report limited host capabilities or missing evidence as displayed.

Use `<command> --help` for parameters. Use argument arrays when invoking the CLI from an application. Keep credentials and raw conversation transcripts out of task evidence.

## Legacy projects

`preflight`, `init`, `export`, `context` and Codex `workflow` support existing installations. Use the host-specific CLI and project path emitted by the plugin hook. Inspect `crew workspace migrate` before switching stores. For old RolePilot role files use `crew migrate`.

In a project still using Codex native workflows, prepare each assignment with `workflow dispatch` and pass its returned agent type, task name and marked message to the host. Observe native receipts, record delivery and arrange an independent review before finishing. Use `workflow report` for evidence. A pending or unavailable host observation requires reconciliation before another dispatch.
