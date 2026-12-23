# Changelog

All notable changes to MailDM are recorded here. Dates are when the change landed.

## 1.1.0 — 2026-12-24

### Changed

- Documentation rewritten to match the code and to say the hard parts plainly: Google Testing-mode 7-day authorization expiry, restricted-scope verification and annual CASA assessment for public launch, named-testers-only until then, brief text kept 30 days then purged, and honest product limits.
- Setup guide is now host-neutral and in working order: database first, then Discord, then Google, then build/start, then the DM test. It covers the Personal, Testing, few-known-users, and public Google paths.
- Architecture doc now describes the in-process scheduler, MySQL/Drizzle storage, and the 30-day retention policy.
- README rebuilt as a landing page: before/after, who it is for and not for, flow diagram, 2-minute sample path, full self-host path, exact command table, provider table, privacy summary, and honest limits.

### Added

- `docs/INTERACTIVE-SETUP.md` — one-decision-at-a-time setup questioning guide for use with a coding agent.
- `docs/FAILURE-MODES.md` — what each failure looks like, why it happens, and what to do.
- `docs/share-kit.md` — draft launch copy. Nothing in it has been posted.
- `CONTRIBUTING.md`, `SECURITY.md`, and `LICENSE` (MIT, matching `package.json`).

### Removed

- Removed the Manus platform dependency and its template surface; scheduling now runs in-process from database schedules, and MailDM self-hosts on any always-on host with MySQL.
