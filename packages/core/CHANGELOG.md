# Changelog: @teststaff/ci-failure-triage-core

## 1.0.0 (2026-12-01)

First public release. The engine of the TestStaff CI Failure Triage tool, moved here from TestStaff's private
repository with fresh history (the first commit names the source commit). Reads Playwright JSON, JUnit XML,
Mochawesome JSON and CTRF JSON, and `.zip` archives of them; groups failures by cause, finds flaky and intermittent
tests, and exports Markdown, JSON and a redacted prompt.
