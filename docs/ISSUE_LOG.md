# Issue log (redo)

Every problem found while building and testing the redo: what happened, why, how it was fixed, and what proves it stays fixed. Newest week last.

| # | Week | Found by | What happened | Cause | Fix | Proof |
|---|---|---|---|---|---|---|
| 1 | 1 | First test run | `TypeError: 'MappedColumn' object is not callable` | A helper called `created_at()` was hidden by a column with the same name | Renamed the helper to `timestamp_column()` | Whole suite runs |
| 2 | 1 | Test run (79/80) | A 7-character room code raised `DataError`, not the CHECK rule | `VARCHAR(6)` refuses it before the rule runs | Separate test that expects `DataError` | `test_room_codes_longer_than_6_are_refused_by_the_column_size` |
| 3 | 1 | Alembic warning | Deprecated `version_path_separator` setting | Newer Alembic renamed it | Use `path_separator = os` | No warning |
| 4 | 1 | Manual run | Seed said "challenges does not exist" | Seed was run after `downgrade base` without `upgrade head` | Documented the order in DATABASE.md | `test_reset_and_rebuild_twice` |
| 5 | 1 | Test run | `select(Challenge)` on a plain connection gave rows, not objects | Core connection, not an ORM session | Use `.mappings()` and dictionary access | Seed tests |
| 6 | 1 | Content review | 6 of 8 multiple-choice answers were "A" | Options written with the answer first | Reordered options | `test_correct_letters_are_spread_out` |
| 7 | 2 | Team history | The team's original deadline came back in the database's local time zone | Time zone not fixed to UTC | All times are time-zone-aware UTC | `test_countdown_is_the_same_when_the_database_uses_another_time_zone` |
| 8 | 2 | Play-through | `ModuleNotFoundError: No module named 'backend'` | Server started from inside `frontend/` | Start it from the project folder (README) | n/a (how-to) |
| 9 | 2 | Play-through | A–D options disappeared once a puzzle closed | The options were only drawn inside the answer form | Read-only options; correct one marked, wrong ones grayed out; server sends `correct_answer` only after close | `keeps the options visible…`, `test_the_correct_answer_is_revealed_only_once…` |
| 10 | 2 | Play-through | "Not quite…" stayed under a challenge after it was solved | Old feedback was never cleared | Hide wrong/error feedback once solved | `hides an old "wrong" message once a teammate solves it` |
| 11 | 2 | Play-through | Other tabs saw the −15 s up to 2 s late | Board checked every 2 s | Check every 1 s during the challenge phase (the server is still the referee) | `CHALLENGE_POLL_MS = 1000` |
| 12 | 2 | Play-through | Re-opening a round still said "you used your try" | Answers are kept for the whole game (by design) | `--reset` dev switch for testing | `test_dev_reset_forgets_only_that_rounds_answers_in_that_room` |
| 13 | 2 | Play-through | Timer kept running after both challenges were solved | No round engine in the redo | Round ends early when both are solved (team rule) + "Round complete" message | `test_solving_both_challenges_ends_the_round_early`, `ends the round early when both are solved` |
| 14 | 2 | Manual run | `Set-Content` not recognized | Typed in Command Prompt, not PowerShell | Not needed: without `.env` the screen already uses the real server | n/a |
| 15 | 3 | Play-through | "Coding" / "Escape puzzle" labels almost invisible | The shared `.tag` style has dark text and expects a colored background; the challenge cards gave it none | `tag--coding` (cyan) and `tag--escape` (light) backgrounds | Checked on screen |
| 16 | 3 | Manual check | `/results` on the API docs page kept saying 401 even with the token typed in | The docs page (Swagger) never sends a header named `Authorization`; the token also needs `Bearer ` in front | Use PowerShell `Invoke-RestMethod -Headers @{ Authorization = "Bearer <token>" }` | 200 with NON_MAFIA / ESCAPED / 8 |
