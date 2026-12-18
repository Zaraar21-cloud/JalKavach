# NeeruSignal

**Who gets help first when reports conflict and boats are scarce?**

NeeruSignal is a planned flood response simulation for EPOCH Zero, statement 4.3. A duty officer compares multilingual reports, examines the evidence behind a proposed allocation and approves simulated actions. No real dispatch or messaging.

## Start here

Read [team kickoff](START-HERE.md) and [agent instructions](AGENTS.md). The [design](docs/superpowers/specs/2026-12-18-flooddesk-v2-design.md) and [implementation plan](docs/superpowers/plans/2026-12-18-flooddesk-v2.md) describe the build. This commit contains the plan and coordination tools. Application code and measured results are pending.

| Owner | First branch | First deliverable |
| --- | --- | --- |
| Zaraar | `zaraar/core` | Shared types, config and sample state |
| Teja | `teja/intelligence` | FakeAi, gateway and live smoke result |
| Sriram | `sriram/console` | Simulation shell and one fixture on the map |

Use Node 24+ from the repository root. Replace Teja with your name.

```sh
node team/tasks.mjs Teja
node team/read.mjs 2 brief
node team/sync.mjs
```

The first two commands work offline. Sync requires Git and authenticated GitHub CLI. Agents with GitHub MCP may read **NeeruSignal team updates**, the numbered task issues and open pull requests directly. See [handoff format](team/issue.md). Keep credentials and real incident data out of the repository.
