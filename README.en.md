# Crew

[简体中文](README.md) · [MIT](LICENSE)

Crew organizes roles, sessions and tasks by project. A bot, an application or a CLI conversation can act as a coordinator. The CLI, TUI and local browser dashboard use one SQLite workspace.

## Start a project

Use Python 3.11 or later. Add the plugin's `bin/` to PATH and run the following commands from the project directory.

```sh
crew project register --path .
crew runtime list --probe
crew dashboard
```

Write your first task in the dashboard and add an engineer. Bind an existing session by exact native ID with `session bind`. A plain dispatch records the assignment. Launching immediately (`task dispatch --launch`) asks the local CLI to run it. You can also create a session before dispatch. Submitting the new-session form requests that the CLI send your opening message. In the TUI, preview the message and confirm to send it, equivalent to `session start --execute`. Either launch may use model quota or incur charges. For keyboard control, run `crew tui`. If the preview returns `can_execute=false`, read the reason. For example, `HOST_DISABLED` means the selected host is disabled. Crew checks authorization again before launch.

If you lose contact after submitting, list unsettled tickets for project P with `crew session ticket-list --project-id P`. To read the original start ticket, run `crew session ticket-status --project-id P --kind start --ticket-id S`, replacing S with the returned `start_id`. Retrying with the same request ID and inputs keeps the original ticket. Consumed messages are never resent, and replaying an open request only reads the result. While the outcome is unknown, keep the reservation and check the host receipt before taking further action. Do not resend under a new request ID.

When you return, a task awaiting your acceptance appears first. Open a delivery file to preview its text, or select the reviewer to return to their conversation. If it needs work, request changes and explain why. The original delivery and review stay in its history.

Run `crew workspace activate` to route the host's enabled, trusted hooks to this project. If it has legacy data, follow the import steps below.

## Existing installations

If a v1 workspace reports `SCHEMA_UPGRADE_REQUIRED`, stop the old scheduling clients and run `crew workspace upgrade` locally. This upgrades the entire workspace and lists tickets that need verification.

Run `crew workspace migrate` to inspect the proposed import. Then run `crew workspace migrate --apply`, stop older plugin clients, and switch with `crew workspace activate`. New projects can activate directly. Use `crew workspace status` to inspect the active mode and `crew workspace rollback` to preserve post-cutover data and return to the legacy entry point. The original `crew migrate` command handles RolePilot imports.

For automation, see `crew task --help`. Mutations support request IDs and task revisions. Available session actions depend on the installed host and the evidence it exposes.

Run `python3 -m unittest discover -s tests -q` for the regression suite. Build the native Codex CLI bundle with `python3 scripts/build_codex_cli.py --output /tmp/crew-cli.zip` using a new output path.
