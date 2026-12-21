# Release rules

Nothing merges into `main` without passing these rules. The reviewer who applies them
(the gate) does not fix branches, does not resolve conflicts for an author, and does not
take a green suite on trust. A rule that cannot be verified at the commit under review is
a blocked merge, not a pass.

Owner: the gate. Changes to this file are themselves subject to it.

## The rules

1. **A change ships with a test that fails without it.**
   Verified by reverting the change, running the suite, watching the new test fail, and
   restoring the change. A test that passes with the code reverted proves nothing and does
   not count as coverage for that change.

2. **No existing test may be weakened, skipped or deleted.**
   Not by deleting it, not by loosening an assertion, not by renaming it to reuse its
   number, not by `skip: true`. A test whose expectations changed because behaviour
   deliberately changed is allowed only when the commit message says which test and why.
   A test deleted on a branch that exists on `main` is a hard block until it comes back.

3. **The full suite runs green on the merge commit itself.**
   Not on the branch tip, not on a working tree, not "green locally before rebase". The
   number quoted in a PR is the number produced by running the suite at the merge commit,
   and the gate runs it.

4. **No conflict markers, anywhere, ever.**
   `<<<<<<<`, `=======`, `>>>>>>>` in any tracked file is a hard block, and it is also a
   block on anything already merged. A merge that leaves markers is not a merge.

5. **Money, sending, deleting and credentials need their safety property proven by a test
   that tries to break it.**
   The same action twice across a crash. The action without approval. The action after a
   cancel. A spend cap counted on the real price. Pruning that cannot delete a decision.
   The test must attempt the failure, not assert that the code looks careful.

6. **No unmeasured claim.**
   "Green", "fixed", "passing", "18/20" mean a number someone produced at that commit.
   Numbers that do not reproduce are reported as false, not as flaky. If a harness cannot
   run in CI (real browser, real pages), the claim is marked unverifiable in the merge
   path and the merge does not depend on it.

7. **No silent behaviour change.**
   Anything user-visible that changes says so in the commit message and in the report to
   the owner: default model, prompts, copy the owner reads, cost, truncation limits,
   approval wording, schedules.

8. **A branch that does not apply to current `main`, or whose suite fails after rebase,
   does not merge. It goes back.**
   The gate names the conflicting files and the reason the conflict is semantic or
   mechanical. Rebase is the author's job.

9. **No word list decides what a message means.**
   Whether something is work or small talk, a question or an order, an approval or a
   mistake, comes from the model or from a structural fact that exists (an approval is
   pending, a task is running, a job is parked). Regex and phrase tables may survive only
   as a labelled fallback for when no model is available, marked as the fallback in the
   code and in the docs so nobody mistakes the floor for the product.

   The exception, and it does not shrink: rules that prevent harm. The approval gate, risk
   classification of destructive actions, protected paths, secret handling, the untouchable
   gate list. Those are not proxies for understanding, they are what keeps the owner safe.
   A claim that one of them is wrong comes with a reproduction, not with an edit.

   A test that asserts a word-list outcome asserts the old design. It is replaced with the
   assertion that matches understanding; it is never weakened to fit.

## Verdicts

- **merge**: all eight rules verified at the merge commit, evidence recorded.
- **fix first**: the change is good but unproven, or does not apply. Named reason, named
  evidence, named next step. Not a rejection.
- **reject**: the change cannot be made acceptable as written (red suite with regressions
  it introduced, tests deleted, behaviour main deliberately changed being reverted), or it
  is not a change at all.

A verdict is only valid with the command that produced its evidence and the commit it was
produced at.

## How the gate verifies

```bash
git fetch origin
git checkout -B gate/<branch> origin/main
git merge --no-ff origin/<branch>          # rule 8: conflicts go back to the author
git diff <merge-base> origin/<branch> -- tests/   # rule 2: deletions, skips, loosened asserts
git grep -nE '^(<<<<<<<|=======|>>>>>>>)' origin/<branch> -- .   # rule 4
```

Rule 3's number comes from CI, not from the gate's laptop. The guard workflow runs the whole
suite on every commit, and a run is only green when both `tests` and `browser-tests` are
green: the `tests` job installs without optional dependencies, so a browser test there is a
skip, and `browser-tests` is the job that actually proves them. A verdict quotes the run id
and the per-job conclusions. A local full run is a fallback when CI has not finished, and it
is labelled as local. `TESTS_ONLY` names a failing test for a report; it never produces a
verdict, because a filtered run is not a suite.

Rule 1, on the branch:

```bash
git checkout -B gate/revert-<branch> origin/<branch>
git diff <merge-base> origin/<branch> -- src | git apply -R   # keep tests, drop the change
node tests/run.js                          # the new tests must fail; only they should
```

Rule 2 in practice: diff the set of test names against `main` and read every removed line
of `tests/`. A test that disappears without a commit message saying so is a block even if
the suite is green, because a green suite that no longer asks the question is not green.

Rule 9 in practice: every regex or phrase table that gates behaviour gets read and put in
one of three buckets. It decides meaning (block, unless it is the labelled no-model
fallback), it prevents harm (leave it alone), or it does neither (it is not this rule's
business). The gate names the bucket in the verdict, because the next reviewer will
otherwise have to guess which one the author intended.

10. **A wiring change is tested through the entry point, not at the seam.**
    When a change connects two modules — a guard called by the bot, a tool called by the
    handler, a decision read by a channel — the test enters through the real entry point and
    asserts the outcome the person would see. A unit test of the function being wired proves
    the function, not the wire.
    Named example: the image filter's Telegram path compared the guard's answer against
    `'delete'` and `'notify'` while `decide()` returns `'kick'` and `'warn'`. Every Telegram
    photo reached the model untouched, both string literals were dead, and the suite was green
    because every test called `decide()` directly and none went through `bot.js`.
    The cheap version of this test is not a browser and not a network call: it is one message
    through the real handler with a stub channel, asserting what was sent, deleted or refused.

## Before the push to main

A push is not done when it lands. It is done when the guard reports on that exact commit.

1. Run the full suite on the tree you are about to push. A commit pushed without a run is a claim nobody made.
2. Do not start the next commit until the guard run for the previous push has reported on that commit's SHA. "The last run was green" is not the same as "this commit is green".
3. A red guard run on main stops all merges until it is green again. Nothing rebases onto a red main.

Why this section exists: two conflicted files reached `main` in one night, because a push was treated as done the moment it landed.

- `08ac488` (fix/persona-voice) committed three conflict markers into `src/ai/guards.js`. They reached `main` in the merge `fb37ed3` at 20:39Z. Node could not parse the module, so the bot could not start and the suite died after four tests. The guard job still reported success, because at that time it only checked for tracked private state.
- `118a7ed` committed three conflict markers into `tests/run.js`. Five commits rode on top of it (`25f2a80`, `90952ef`, `72b3542`, `02ba84f`, `be2c8b8`) before `0ed2acc` resolved them at 01:13Z. Every suite claim in that window was impossible: the runner cannot load the file, so it exits before a single test runs.

Both were caught by a workflow job, not by the person pushing. Rule 4 blocks the merge; this section is the part a workflow cannot do for you.

## Test numbering

Test numbers are assigned on `main`, not on branches. Two branches that both add a test
117 will conflict on rebase, and the number that survives may be the weaker test. The
author renumbers on rebase; the gate checks that the number a PR cites still names the
test it claims to.

## Where the rules do not apply

None of them are waived for documentation, config, workflow, or "merge only" changes. A
docs commit still runs the suite and still has no markers. The cost of the exception is
always paid later by someone who did not get to choose.
