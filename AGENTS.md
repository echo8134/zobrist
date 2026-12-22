# zobrist

Write everything in the repository in English, whatever language the conversation uses. `ARCHITECTURE.md` is the map, and its invariants are binding.

## Gate

Run `scripts/check.sh --all`, as CI does, and quote its last lines before reporting work done. Fix the cause, never the gate.

The gate is `scripts/`, `.github/`, `clippy.toml`, `deny.toml`, `rust-toolchain.toml`, `.config/nextest.toml`, the `Cargo.toml` lints, and this file. Get the maintainer's yes before merging a PR that loosens the gate, deletes a test, weakens an assertion, or changes this file. Loosening lets something pass that failed before.

## Coding rules

- No `utils`, `helpers`, or `common` modules, and no single-caller abstractions.
- Prefer an existing file. Create one only for a new logical unit.
- Use full words in names, not `q` or `cfg`.
- For a bug fix, first write a failing test and run it to see it fail. Then fix the implementation in a separate edit and rerun the test.
- Make mechanical rewrites with rustfmt, a script, or `cargo fix`, never by hand, and review the diff.
- Past the boundary parsers, handle only the cases the spec names, and ask first about others.
- Tests are the specification. Call code as users do and assert literal expected values.
- Use comments only for reasons the code cannot show. Give no time estimates.
- Name the base commit in each delegated worktree brief, and check the agent's `git rev-parse HEAD` before it edits.

## Workflow

- The backlog is GitHub issues. `idea` marks a wish, `spec` a step ready to build, and `bug` a defect.
- Read an issue with `gh issue view N --json title,body,labels`. Create one with `gh issue create --label spec --body-file FILE`, using its form's field labels from `.github/ISSUE_TEMPLATE/` as ordered `###` headings.
- Write the spec before any code. A `feat` or `fix` PR implements and closes one issue. Other PRs need an issue only when one defines their scope.
- Agents may create issues, branches, commits, and PRs. Branch from and target `main`, the only long-lived branch. Releases are tags on `main`.
- Keep PRs small and single-concern, with Conventional Commit titles.
- Fill the PR body from `.github/pull_request_template.md`, keeping `Why`, `Scope`, and `Verification` and deleting empty sections. It becomes the squash commit body, so keep it under about 40 lines.
- Get the maintainer's yes or no before coding a hard-to-reverse decision, and record it under Decisions in `ARCHITECTURE.md`.
- After a handful of feature PRs, open a simplify-only PR.

## Releases

Only the maintainer merges the release-plz PR on its `release-plz-*` branch, without review, because merging publishes a release. Write `feat`, `fix`, and `perf` PR titles for chess players because they become changelog entries.

## Review

- Name topic branches `claude/<topic>` or `codex/<topic>` after the author. The agent that did not write a PR reviews it.
- Give each `feat`, `fix`, `refactor`, or `perf` PR, and any PR that touches the gate, one review round. Other PRs merge on green checks.
- Once checks pass, comment `@codex review` once on a `claude/<topic>` PR. For a `codex/<topic>` PR, a Claude session reviews the diff against the Code Review Rules and posts each finding as a review comment.
- Fix defects the diff introduced and file others as `bug` issues. Dismiss style, taste, and gate-checked findings with a one-line reason in the thread. Ask the maintainer about security or data-loss findings you cannot settle. Resolve every thread before merging.
- Request a second round only after a first-round code fix, never a third. If round two finds another defect, stop and ask.
- If review follow-ups grow the diff by more than half or add new state, stop and ask.
- Squash-merge once checks are green and this section allows it.

## Code Review Rules

Reviewers report defects the diff introduces and leave formatting, naming, and lints to the gate. Report any of the following.

- Breaking an invariant in `ARCHITECTURE.md`.
- Adding a crate or changing a dependency edge or invariant without updating `ARCHITECTURE.md`.
- Deleting a test, weakening an assertion, or loosening the gate without saying in the PR body what gets weaker and why.

## Rules hygiene

- Before proposing a rule, prevent the mistake with structure or types, then a gate check whose error names the fix, then a test.
- A new rule must be non-obvious, actionable, and state its reason. It needs two incidents, or one when the mistake is silent and costly. Clarifications are welcome.
- Propose rules under a "Suggested AGENTS.md additions" heading in the PR body. Never edit this file during feature or fix work.
- Keep lint rules and architecture descriptions out of this file. Put crate rules in that crate's `AGENTS.md`.
- Delete a rule in the PR that makes a check enforce it. Simplify-only PRs drop rules that no longer change behavior.

## Boundaries

Never push to `main` directly, enable auto-merge, merge with `--admin`, force-push, change repository settings or rules, create remote repos, or touch releases or secrets. Add no attribution trailers.
