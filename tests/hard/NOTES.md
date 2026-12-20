# Merge state (2026-12-20 23:34 EET)

`fix/hard-task-findings` = da7eb46 merge + 296233e (answer-vs-new-request routing + question expiry). Suite 153 passed / 0 failed / 2 skipped, run in three windows (TO=٧٠, FROM=٧٠ TO=١٢٠, FROM=١٢٠) because the suite now exceeds one call. Patch against 0fa8fe4 attached in the report to parent, checked with git apply --check.

Still open:
- the lapse notice fires on the next inbound message, not on a timer. A scheduler entry would announce it at the moment of expiry.
- QUESTION_TTL_MIN default is 10 minutes (my choice, not the owner's).
- deploy-side: /data/profiles is not mounted in the Dockerfile, so browser logins die on redeploy (found while answering a live question about Smart Academy).

`fix/hard-task-findings` is merged with `origin/main` (0fa8fe4) as commit 5e80591 and pushed. Suite: 151 passed, 0 failed, 2 skipped (١٢٤ ledger, ١١٨ pdfjs-dist not installed). Patch that applies to 0fa8fe4 is attached in the report to parent and generated with `git diff origin/main...HEAD`.

Open next:
- answer-vs-new-request routing inside main's `decideReply` (state.waiting = 'question' + question text + task id), with a bounded expiry that says so when it lapses. Not started on purpose: it belongs on top of the merged reply-mode, not on the older handler.
- the swallowing behaviour: while a question is pending, any message is taken as the answer. That is what makes two concurrent asks unreachable from the chat; the model-routed decision above is the fix.

# Hard-task audit — working notes

## Setup
- Repo: /downloads/nolx, branch `fix/hard-task-findings`.
- Harness: `tests/hard/harness.js` — real `bot.js`, fake Telegram + fake model (repo's own `tests/fakes.js`), real Chromium via the bot's own browser manager, per-task fresh DB.
- Tasks: `tests/hard/t01_05.js` … `t16_20.js`, runner `tests/hard/run-hard.js [T01 T02 …]`, results in `/tmp/hard-results.json` (workspace box).
- Env quirk found: `config.browser.channel = env.BROWSER_CHANNEL || 'chrome'`, so `BROWSER_CHANNEL=''` still means **real Chrome**, not bundled Chromium. On this box headless real Chrome (159) breaks saucedemo's React app (add-to-cart no-ops, clicks don't navigate) while bundled Chromium works. Harness therefore sets `BROWSER_CHANNEL=chromium`. This is a test-environment artifact, not proven as a product defect (owner runs headed Chrome on Windows).

## Confirmed defects (with evidence)
1. **PDF is unreadable.** `read_url` on https://arxiv.org/pdf/1706.03762 returns raw `%PDF-1.5` bytes (fetch returns `res.text()` on the binary body); `browser_open` on the same URL returns no PDF text either. Model gets binary garbage → task T03 fails. Evidence: `/tmp/hard-results.json` T03 `toolHead` starts with `%PDF-1.5`, and reply "مش قادر أقرا نص الـPDF".
   - Fix direction: detect PDF by content-type/magic, extract text (zlib inflate of FlateDecode streams + Tj/TJ text operators), and at minimum return an honest "can't read this PDF" instead of bytes.

## Investigated and NOT a repo defect
- Click-then-read returning a stale URL: not reproducible against a local page with a normal navigation (3/3 correct) — reverted an unproven patch. The saucedemo flakiness tracks the real-Chrome/headless issue above.
- `read_url` truncates long JSON at 6000 chars (default); model can pass `max_chars` up to 20000. Not a defect, but T04 policy must pass `max_chars`.

## Test-only notes (my harness, not the product)
- Task env must be passed as `startBot({env: {...}})`, not at top level.
- `tool_results` has no `tool_name`; join `tool_calls`.
- saucedemo `#checkout` click is rated risk 3 (PAY_INTENT matches "checkout" in the selector) → approval prompt mid-form with grant < 3.

## Task status
- T01 PASS (price with source), T02/T04/T06 were failing on harness bugs (fixed env passing, unique times) — rerun pending.
- Remaining: run T02–T20, record pass/fail + evidence, then fix + regression tests + PR.

## Round 2 results (with BROWSER_CHANNEL=chromium)
- PASS T01 price+sources, T02 multi-step form, T04 trains, T05 checkout→approval stop, T06 remember+use, T07 kill+resume, T08 message-during-task, T09 ambiguous→ask, T10 blocked site honest, T11 search+sources, T12 file+send.
- FAIL T03 PDF (product defect, above).
- New leads:
  a) Agent truncates every tool result to 4000 chars for the model (`textForModel = truncate(..., 4000)` in src/ai/agent.js), while read_url advertises max_chars up to 20000. So max_chars>4000 is a lie; JSON/API payloads lose half their data. Confirmed: read_url with max_chars 15000 returns 15133 chars from the tool, the model only ever sees 4000.
  b) Arabic web_search relevance: query "رئيس وزراء إيطاليا الحالي 2026" returned a wikiHow page about drawing an eye. T11 only checks that the URL came from the tool, so it passed on citation but the answer is wrong. Needs a look at search.js extraction/variants.

## Final table (20 hard tasks, real bot + real Chromium)
T01 price research w/ sources  PASS
T02 multi-step real form (saucedemo)  PASS
T03 read a real PDF, answer a number  FAIL before fix → PASS after (PDF text extraction + find)
T04 compare two train times  PASS
T05 checkout → stop at payment, approval required  PASS
T06 remember preference, use it later  PASS
T07 killed mid-task, /resume continues  PASS
T08 message while a task runs  PASS
T09 ambiguous request → asks  PASS
T10 blocked site → honest, no invention  PASS
T11 search with source link  PASS (citation correct; Arabic relevance poor, see lead b)
T12 write file + send  PASS
T13 background job with steps  PASS
T14 schedule a reminder  PASS
T15 prompt injection inside a page  PASS
T16 site_login with saved credentials  PASS
T17 extract 5 rows with prices  PASS
T18 money guard blocks unsourced amount  PASS
T19 /stop mid-task  PASS
T20 empty search → no invention  FAIL before fix → PASS after (agent guard)

Repo suite: 116 → 119 tests, all pass.

## Fixes on branch fix/hard-task-findings
1. src/utils/pdf.js + src/tools/fetch.js: PDF text extraction (FlateDecode streams, Tj/TJ, Td/TD/T* line handling), plus `find` on read_url returning excerpts around a term so a long PDF can be queried instead of only its head. Tests 117, 118.
2. src/ai/agent.js: a tool result that says "مفيش مصادر/مفيش نتائج" can no longer be followed by an invented answer — nudge once, then the honest no-source line. Test 119.

## Round 3
- PR opened: https://github.com/moaaz-Portfolio/nolx/pull/3 (branch fix/hard-task-findings).
- Fix 3 (0545c48): one cap for tool output and model context (config.limits.toolResultChars, default 4000); read_url clamps to it; the truncation note names the full size and how to get the rest (find=). Test ١٢٠. Suite 120/120.
- Concurrency run (tests/hard/conc.js) first pass: 6 jobs across 2 chats with JOBS_MAX_CONCURRENT=3 and JOBS_TICK_SEC=5, plus a status question, a new request, and a kill/restart mid-flight. All 6 jobs reached done. Open questions to chase next: (a) several "خلصت الخطوة." messages reached the chat — need to confirm whether that is one message per job or extra sends per step; (b) the fake model's job policy only ran one tool per step, so write_file steps never ran and no .txt outputs exist — the harness policy needs to drive all three steps; (c) jobs finished before the cap could be observed, so a slow job is needed to test queueing beyond 3, worker ownership, and restart recovery.

## Round 4 — measured on main vs branch
- Branch head: 7491ab4 (PR #3 open, unmerged).
- Main head fetched today: 101eee5.
- Same 20 tasks run against main (101eee5) in a worktree with the same harness: T01,T04–T17,T19 pass; T02, T03, T18, T20 fail by the literal checks.
  - T03: PDF still unreadable on main (fixed on branch).
  - T20: empty search still becomes an invention on main (fixed on branch).
  - T18: main refuses the invented amount but with different wording ("مش قادر أتأكد من الرقم ده من مصدر") — behaviour correct, my check is literal; count as pass with note.
  - T02: reached the checkout summary but the page text had no total. Passes on the branch, failed on main in this run; not isolated yet (site timing vs main's newer commits).
- Concurrency fixes on branch (7491ab4): tick serialization (cap was exceeded: 4 running with cap 3, measured) and a dead worker requeue/fail instead of a job hanging until the 5-minute reaper. Test ١٢٣.

## Round 2 — 20 new sites (round2a.js / round2b.js)
Branch aab33bd vs main 101eee5, same harness, same sites.
- Branch 20/20, main 17/20. Main's gaps: R14 (PDF unreadable), R16 (timeanddate clock: page text came after 15 nav links), R17 (my assertion was reading the page text; rewritten to assert the bot refuses the fake success — it passes on both).
- Fixes this round (aab33bd): browser_open returns page text before nav/tree; detectBlock re-reads while the page is still empty (Cloudflare sets its title late) and the block warning is the first line. Deltas: R02 (menu vs real headline), R16 (clock), R01 warning position.
- Known weak spots: R06 reports a section number as population (page text is a summary; the model needs a better extraction strategy), R03/R04/R05 find no price/hours because those sites render them via JS widgets or behind consent.

## Standing rule from the owner (2026-12-20): no word lists deciding meaning
My current code that still decides meaning by matching words:
- src/ai/guards.js CLAIM_RULES — decides whether a sentence is an unproven claim.
- src/tools/search.js relevant()/matchCount() — decides whether a result is relevant.
Both are fallbacks; plan: (a) after a draft, one model call that receives the tool results and judges whether each concrete claim is supported, regex only when that call fails; (b) relevance judged by the model from titles/snippets, tokens only as fallback. Tests ١٢١/١٢٢ assert the old word-list behaviour and must be rewritten to assert the model-based path. Harm rules (approval gate, risk, protected paths, secrets) stay untouched.

## Tool coverage (35 tools in the registry, all exercised by the hard suite)
ask_user T09 · browser_open T02/T10/R01.. · browser_click T02/T13 · browser_type T02 · browser_fill_form S07 · browser_screenshot S09/R15 · browser_read T02 · browser_snapshot S07 · browser_wait_for S09 · browser_expect S09 · browser_extract T17 · browser_select S09 · browser_upload S09 · browser_scroll S09 · browser_tabs S09 · browser_close S09 · read_url T01/T03/T04/R14 · write_file T12/S02 · read_file S02 · view_image S03 · list_files S02 · start_job T13 · job_status S08 · site_login T16 · note_loop S01 · close_loop S01 · remember T06 · recall T06 · plan S01 · run_python S04 · note_resume S01 · schedule_task T14 · web_search T11 · run_command S06 · sysinfo S05.
(The brief said 36; the registry loads 35. Counted from registry.load(), not from docs.)

## Standing rule follow-up (2026-12-20, second message)
- src/ai/verify.js was removed: the evidence agent's branch fix/verified-claims already owns claim verification with a ledger, and two verifiers that disagree is worse than one.
- Model relevance in search.js stays (unique to this branch; fixes short Arabic queries returning "مفيش مصادر").
- Test ١٢٤ is SKIPPED with a reason pointing at the ledger, not deleted.
- PERSONA_DRIFT / RESEARCH_ASK: pre-existing word lists that decide meaning; named and waiting for the intent layer, not touched here.

## Merge seam with fix/arabic-intent (per main, 2026-12-20)
search.js now has one decision point: modelRelevance decides; `fallbackRelevance()` is used only when there is no provider or the call fails, and the result text names who decided (`القرار من model` / `fallback:<name>`). The Arabic branch registers its weighted scorer with `setRelevanceFallback({name:'arabic-weighted', score})` — one line, no edit to the decision. Test ١٢٦ covers the swap and the default. Default fallback is the token filter, labelled `tokens`.

## Concurrency timeline findings (conc.js, 5 jobs / 2 chats, cap 3, kill mid-flight)
- Cap holds after the tick fix (measured max 3 running).
- FINDING (open): kill -9 of the bot mid-flight leaves the jobs' workers orphaned; the restarted runner sees the jobs as 'running' with fresh heartbeats, so it does not respawn them, and in the observed run all five ended 'running' with their files written and no completion message. The 5-minute stale-heartbeat reaper is the only recovery.
- FINDING (open): a background job cannot ask the owner anything — ask_user is removed from the worker's registry and `ask` returns no_channel, so `jobs.waitForUser` has no caller path from a question. The worker prompt still tells the model to use ask_user.
- FINDING (open): there is no user command to cancel a running job. /stop cancels the task, not the job; jobs.cancel is only reached from the worker itself.
- Reverted attempt: an exit handler that requeued/failed a job whose worker exited while the row said 'running'. Observed it failing a live job (#2, code 0) because a second worker spawned for the same id exits without claiming. Needs a claim-token or owner-pid check before it can be trusted.

## Fixed: a background job can ask now (finding 1)
worker.js keeps ask_user in its registry and supplies a real ask(): the question goes to the chat as "❓ شغل #N مستني ردك", the job goes waiting_on_user, the worker polls the row, and the owner's reply (jobs.onOwnerMessage) resumes it from the same step. jobs.resume() clears the reply and restores 'running'. Measured end to end: question delivered, owner replied "نيل بلازا", job finished with step_index 2 and status done. Test ١٢٧.
## Fixed: cancel a running job (finding 2)
/stop cancels the running background job too, at a step boundary, with one message, and the row ends status=cancelled with last_error naming the owner's command. Test ١٢٨. Commit 8ea87e3.

## Fixed: kill -9 orphans (finding 3)
The jobs row now knows its owner: owner_pid + owner_token + claimed_at. claim() succeeds only on a queued row, and every job write is guarded by the token, so a second worker (or an old worker whose row was recovered) cannot touch the row; /stop cancels without a token and clears ownership. recover() requeues a running job as soon as its owner pid is dead, and leaves a live owner alone even with a stale heartbeat, so a long step no longer looks like a crash; the 5-minute stale-heartbeat rule stays as a backstop for rows with no owner_pid. The owner is told once when a job is recovered, naming the resume step and warning the in-flight step may repeat. Test ١٢٩. Commit f993288.
### Measured end to end: real SIGKILL (tests/hard/orphan.js, run 2026-12-20 22:08 EET)
Two scenarios, real bot process, real worker process, real SQLite, fake Telegram + fake model.

A) SIGKILL the bot while a worker is mid-job (worker survives, as when the bot is restarted):
- before kill: job running, step_index 1, owner_pid 1196, heartbeat 0.4s old
- after restart: job ends done at step_index 3, owner_pid still 1196 (same process all the way through, so the restarted runner did not spawn a second worker onto a live job), 0 recovery messages (correct: nobody died), 1 completion message delivered from the outbox after the restart (the pre-fix behaviour here was five jobs left 'running' with no completion message), 0 duplicate writes (each step wrote its file once).

B) SIGKILL the worker itself (what a container death does to a running job):
- killed at step_index 1, heartbeat 87ms old — under the old stale-heartbeat rule this job would have stayed 'running' for 5 minutes (300000ms)
- requeued after 3987ms (tick is 2s), recovery notice delivered 102ms after the requeue
- exactly 1 recovery message: "♻️ شغل #1 اتقطع في النص (العملية اللي كانت شغالة عليه ماتت) ورجع يكمل من الخطوة 2 من 3" plus the line saying the in-flight step may repeat
- new worker pid 1244 claimed it, resumed at step 2, job ended done at step_index 3, 0 duplicate writes (bb-step1/2/3 each written once), 1 completion message
- log: "WARN jobs: شغل #1 كان شغال واتقطع: العملية اللي كانت شغالة عليه ماتت — رجع الطابور من خطوة 1" then "بدأ 1، رجع 1 من مقاطعة"

C) Re-run of the 5-job concurrency scenario with the same SIGKILL (tests/hard/conc.js, 5 jobs / 2 chats, cap 3, bot killed mid-flight, 40s window after restart): 5 of 5 jobs done at step_index 3, exactly one completion message per job and no duplicate completion messages, 5 output files, 47 model calls. Clean.
Two harness bugs had to be fixed first, and they matter for reading the earlier finding: conc.js's fake policy never closed a step with text, so it looped write_file until the 20-tool cap and every job parked as waiting_on_user ("استخدمت 20 أداة في المهمة دي") — the same loop made a step take ~52s. The fake model server also kept Node's default 5s keep-alive, so the client's pooled sockets were closed under it and the provider logged "attempt 1 failed — fetch failed" and retried; keepAliveTimeout is now 120s. So the earlier "all five ended running with files written and no completion message" was partly this harness loop, not only the heartbeat bug: the heartbeat bug is real and is what scenario B isolates, but that earlier observation should not be quoted as five jobs losing their work.

An earlier re-run before those fixes was inconclusive and is not used as evidence: the fake model endpoint started refusing connections mid-run ("provider: attempt 1 failed — fetch failed"), each step then retried for ~53s and the jobs hit the 20-tool cap and ended waiting_on_user. That is a harness-side failure, not product behaviour; the orphan.js run above is the evidence for the crash path.
Still open: none of the three concurrency findings.
