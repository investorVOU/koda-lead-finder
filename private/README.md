# Private client acquisition system

This directory documents the private work requested in `myAIagent/readme.md`.
The independently deployable implementation lives in [`../client-agent`](../client-agent/README.md).
It is separate from the public KodarAi application, its customers, billing and sending lists.

The brief covers discovery, evidence-based website research, qualification, outreach drafts,
consent-gated communication, a unified inbox, durable workers, proposals and revenue tracking.
See the implementation checklist and architecture in `client-agent/docs/` for the actual
implementation status, operational boundaries and setup requirements.

Private means authenticated and intended for the owner; this folder name does not change
Git visibility. No credentials, recipient exports or production database backups belong in Git.
No real outbound communication is enabled by creating or testing this project.
