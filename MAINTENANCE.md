# Maintenance policy

Kritzel (`open-skribbl`) is in maintenance mode. Prioritize security, reliability,
release readiness and documentation over new features. KubeDojo is the owner's
flagship project; coordinate maintenance across KubeDojo, Kritzel and Brain Fitness.

## Scope of standing permission

This document records the owner's current maintenance boundaries. It does not
grant a new agent additional credentials or permissions. More restrictive
current owner instructions always take precedence.

- Only verified, low-risk Dependabot or Renovate **patch-only** updates (or
  equivalent same-version image/action digest updates) may be merged without a
  separate owner decision. Verify the bot identity, exact dependency versions,
  actual diff including transitive lockfile changes and upstream release notes
  or digest provenance. No unrelated code, toolchain, distribution, API or
  runtime behavior changes may be included. Treat ambiguous digests and
  pre-1.0 compatibility changes as requiring review.
- Confirm the current main base, exact PR head, mergeability, all required CI
  and security checks (not merely a green summary), and that no applicable
  check was skipped or is unavailable. Recheck immediately before the merge.
  If a reviewed pure patch is stale, one `@dependabot rebase` per stale head
  is permitted; wait for its new head and re-evaluate everything. Never rebase
  a risky or unrelated PR under this permission.
- All minor and major updates, mixed or unclear groups, architecture,
  security-surface and application changes require explicit owner approval.
  This includes dev dependencies, toolchains and release tooling. Security
  findings need prompt reporting; they do not relax these merge rules.
- Stop on red, missing, pending or unverified checks, a suspicious diff,
  breaking changes, or an unexplained failure. Report the exact evidence and
  recommended next step. Do not retry until green, weaken tests, bypass
  checks, or silently fix a failing dependency PR.
- Never push directly to main, force-push, rewrite history, remove branches,
  change repository settings, or access secrets. No release, tag, publication,
  deployment or non-patch merge without explicit owner approval.
- Keep changes small, one concern per PR, with spec-linked regression tests
  where behavior changes. Across the three repos, propose at most one new
  small maintenance PR per week in the routine (not one per repository).
  Existing authorized work and urgent security findings are reported
  separately; obtain approval before expanding scope.

## Weekly Monday review (12:00 Europe/Berlin)

The owner already has a standing weekly maintenance review. This runbook is
for that review and for coding agents working on the repo; it does not create
another scheduled workflow.

1. Read the current main SHA, open PRs, current CI and security results.
   Classify actual diffs under the permission above; only merge verified
   eligible updates, and confirm the resulting main status.
2. Review advisories and available scanner results. Escalate a new critical
   or high finding with affected versions and a recommendation, without
   exposing secrets or non-public vulnerability details.
3. Check stale PRs, issues, branch hygiene, release/documentation drift and
   the most valuable small reliability or security improvement. Report
   candidates, not an automatic backlog of PRs.
4. Send a concise owner report grouped as **Merged**, **Waiting**,
   **Escalated**, and **Observations**. Include repo/PR links, exact SHA or
   update range, CI status, unresolved risk and a concrete recommendation.
   Distinguish tool-verified evidence from unavailable checks.

## Dependency update proposals

Dependabot runs on Mondays. Version-update groups separate patches from
minors; majors remain separate proposals. Existing cooldowns and security
update behavior are preserved. A group name is only a hint: the actual diff
and upstream changes determine eligibility, never the label alone.

Reference: [GitHub Dependabot options](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference).
