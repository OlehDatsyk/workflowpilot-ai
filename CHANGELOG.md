# Changelog

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Free demo setup for Render with a temporary built-in database, and a notice about it on the sign-in pages

### Changed

- The free Render setup uses a free Neon database instead of Render's, which expires after 30 days

## [1.0.0] - 2026-12-29

First release.

### Added

- Accounts, workspaces, roles, invitation links and an audit log
- Visual editor with validation, version history, conflict detection and recovery of unsaved work
- Manual, schedule and signed webhook triggers
- HTTP, email (SMTP, Resend), task, transform, notification and AI steps (OpenAI, Anthropic, Gemini)
- If / else, list filter, early end, error paths and joining branches
- Execution engine on PostgreSQL with retries, time limits, cancellation, crash recovery and protection against
  duplicate runs
- Run history with step details, analytics, tasks and notifications
- Assistant that drafts, explains and improves workflows, with approval before anything is saved
- Start files for Windows and Mac, Docker Compose, Render Blueprints and GitHub Actions

### Fixed during the pre-release audit

- See the findings in [PROJECT_REVIEW.md](PROJECT_REVIEW.md)
