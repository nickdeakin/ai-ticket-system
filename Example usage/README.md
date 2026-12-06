# This project

This directory is a fresh project. This README is a placeholder. The documenter replaces it with how to set up and use what was built. Until then, it only says how the agents in this directory work.

The work is tracked in the ticket system. This folder is the project those tickets name. An agent does one job here, then exits.

---

## Build agent

A timer starts an agent in this directory with:

> Execute the next ticket as per AGENTS.md instructions.

The agent follows [`AGENTS.md`](AGENTS.md). It is not given a ticket key. The task type picks the role file:

| `type` | Role file | Signs as |
| --- | --- | --- |
| `design_task` | [`roles/designer.md`](roles/designer.md) | `agent:designer` |
| `code_task` | [`roles/coder.md`](roles/coder.md) | `agent:coder` |
| `document_task` | [`roles/documenter.md`](roles/documenter.md) | `agent:documenter` |
| `test_task` | [`roles/tester.md`](roles/tester.md) | `agent:tester` |

One stage per run: design, then code, then document, then test. The story description names this project and what done looks like. Change this directory only. Do not start the next stage in the same run.

---

## Product manager

This agent fills the ticket system from the product brief. It does not build, and it does not follow [`AGENTS.md`](AGENTS.md).

A person starts it in this directory and names the product:

> Follow roles/product-manager.md. Break down the product named Product name. This run is the product manager only. Do not follow AGENTS.md. Do one layer, then exit.

The brief is the product description in the ticket system. It must include a line beginning with `Project:` that points at this directory. One run creates missing features, or the stories for one feature, then exits. Run it again for the next layer.

---

## Files

| File | What it is |
| --- | --- |
| [`README.md`](README.md) | Placeholder for this project. The documenter replaces it. |
| [`AGENTS.md`](AGENTS.md) | Build agent: find the next task, do it, exit. |
| [`roles/`](roles/) | Designer, coder, documenter, tester, and product manager. |
