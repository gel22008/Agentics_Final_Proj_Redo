# CodeMafia Database (Week 1, + migration 0002 in Week 3/4)

Owner: Gabriella Luciani. PostgreSQL + SQLAlchemy + Alembic, as agreed with the team.

This file explains **what is stored, how the tables connect, what rules the database
enforces, and how to set it up**. Anything marked **ASSUMED** was not confirmed by the
teammate who owns that part. Please check those before building on them.

---

## 1. Setup (Windows / PowerShell)

Prerequisites: Python 3.11+, PostgreSQL 13+ (we use 18), Git.

```powershell
# 1. Create the two databases (asks for your postgres password)
createdb -U postgres codemafia_redo_dev
createdb -U postgres codemafia_redo_test

# 2. From the repo's top folder: make a virtual environment and install packages
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt

# 3. Settings: copy the example, then put your password in .env
copy .env.example .env

# 4. Build the tables, then load the 10 challenges
alembic upgrade head
python -m backend.app.db.seed

# 5. Run the tests (they use codemafia_redo_test ONLY)
pytest -v
```

macOS/Linux: same steps, but `source .venv/bin/activate` and `cp .env.example .env`.

### Reset / rebuild the dev database
```powershell
alembic downgrade base      # removes all tables
alembic upgrade head        # builds them again
python -m backend.app.db.seed
```
The seed is safe to run any number of times: it updates challenges instead of copying them.

### Manual restart check (real PostgreSQL restart)
See `backend/tests/restart_check.py` (write, then restart PostgreSQL as admin, then read).

---

## 2. The 7 tables

All IDs are **UUIDs** (agreed with Jiya). Times are stored with time zones (`timestamptz`).

```
sessions 1───* players 1───1 role_assignments
   │              │
   │              ├──* attempts *───1 challenges
   │              └──* votes (voter and target)
   └──0..1 results   (survives the session being deleted)
```

### `sessions`: one game room
| Column | Meaning |
|---|---|
| id | UUID |
| room_code | 6 characters, `A-Z` / `0-9`, unique (e.g. `AB7K9Q`). Separate from the UUID (agreed with Jiya). |
| phase | One of `WAITING, SABOTAGE, CHALLENGE, DISCUSSION, VOTING, ROUND_RESULTS, GAME_OVER` (exact names from Jiya). Default `WAITING`. |
| current_round | 0 while WAITING, 1–5 during the game |
| started_at | When the host started the game (Jiya: creation/start/completion times) |
| phase_started_at, phase_deadline | When the current phase started/ends. Used for **every** phase (voting, discussion…), not only challenges. **Lengths not decided yet**; empty until the phase engine sets them. |
| created_at, ended_at | |

### `players`
| Column | Meaning |
|---|---|
| session_id | Which room (deleting the room deletes its players) |
| display_name | 1–40 characters, not blank. Not unique. 40 matches Jiya's `PlayerInput` (her server accepts 1–40). |
| token_hash | SHA-256 hash (64 lowercase hex chars) of the player's secret token. **The raw token is never stored.** Confirmed by Jiya's SESSION_INTEGRATION.md. |
| is_host | At most one host per room |
| is_active, eliminated_in_round | Eliminated players: `is_active = false` and the round (3–5) they were voted out. Eliminations start in round 3 (proposal). |

### `role_assignments`: secret roles (Jiya's section)
| Column | Meaning |
|---|---|
| player_id | One role per player |
| role | `MAFIA, DETECTIVE, HACKER, CIVILIAN` (same as Jiya's `Role` enum) |

### `challenges`: the 10 questions (Gabriella's section)
| Column | Meaning |
|---|---|
| id | UUID made from the label (`uuid5`), so it's **identical on every computer** |
| label | `C1`, `E10`…: just a name tag for the question |
| kind | `CODING` or `ESCAPE` |
| category | e.g. DEBUGGING, RIDDLE, CIPHER |
| round_number | Which round it's used in (1–5) |
| title, prompt, background, code | What players read. `code` is separate so the screen can show **line numbers** (C1 counts blank lines). |
| answer_type | `NUMBER`, `CHOICE` (`TEXT` reserved for later) |
| options | Multiple-choice options `[{"id": "A", "text": "..."}]`; only for CHOICE |
| accepted_answers | **PRIVATE.** List of correct answers, already cleaned up (trimmed, capitals ignored). |
| hint | Can be hidden by a future Mafia sabotage |
| explanation | Why the answer is right. **Only shown once the question can no longer be answered.** |
| difficulty | EASY / MEDIUM / HARD |
| est_solve_seconds | Draft estimate for an average college student |
| time_limit_seconds | **Empty on purpose.** Draft rule: limit = estimate ÷ 0.75 (`suggested_time_limit()`), but nothing is final until we playtest with real people. |

### `attempts`: every submitted answer (Gabriella's section)
| Column | Meaning |
|---|---|
| session_id, player_id, challenge_id, round_number | Who answered what, when |
| submitted_answer | What they typed/picked (1–500 characters) |
| is_correct | Was it right? |
| counts_toward_progress | `true` for exactly **one** correct attempt per challenge per game: the one that moved the team's progress. |
| penalty_seconds | Time taken off for a wrong answer (amount not decided yet) |
| seconds_into_phase | How far into the phase it was submitted, giving **real solve times for playtesting** |

**Two players answer correctly at the same time:** both rows are saved with
`is_correct = true`. The server handles answers one at a time (it locks the room), so the
first one gets `counts_toward_progress = true` and the second gets `false`. A unique rule
makes it impossible for two rows to both count, even if the server had a bug.
Team progress = number of rows with `counts_toward_progress = true` (8 = escape).

### `votes` (Priyanshi's section)
| Column | Meaning |
|---|---|
| round_number, voter_player_id, target_player_id | One vote per player per round. Voter and target must be in the same room. |

### `results`: finished games (Michael's section)
| Column | Meaning |
|---|---|
| session_id | Link to the room. **If the room is deleted, this becomes empty but the result stays.** |
| room_code | Copied in, so match history can still show it |
| winner | `NON_MAFIA` or `MAFIA` (API.md section 10) |
| win_reason | `ESCAPED`, `MAFIA_ELIMINATED` (team wins) or `ROUND_LIMIT` (round 5 ended), `MAFIA_PARITY` (one non-Mafia left) (Mafia wins). Names from API.md section 10. |
| rounds_played, challenges_solved | |
| players_snapshot | `[{player_id, display_name, role, eliminated_in_round, score}]` (API.md lists result players by `player_id`), so roles can be revealed and shown in history. `score` is empty: **scoring rules not defined yet**. |

---

## 3. Rules the database enforces (constraints)

| Table | Rule | Why |
|---|---|---|
| sessions | room_code matches `^[A-Z0-9]{6}$` and is unique | agreed format; no two rooms share a code |
| sessions | phase is one of the 7 names | stops typos like `LOBBY` |
| sessions | WAITING ⇔ round 0; round 0–5 | rounds start at 1 once the game starts (Jiya's spec: "WAITING has round 0") |
| players | token_hash is 64 lowercase hex chars, unique | only hashes are stored |
| players | at most one host per room | |
| players | eliminated only in rounds 3–5, and `is_active` matches | rounds 1–2 have no eliminations |
| role_assignments | each player at most 1 role; each role at most once per room; player must be in that room | never two Mafia |
| challenges | ESCAPE ⇒ CHOICE; CODING ⇒ NUMBER or CHOICE | agreed question formats |
| challenges | CHOICE ⇔ has options; at least one accepted answer | |
| challenges | one CODING + one ESCAPE per round | each round gets a pair |
| attempts | only correct answers can count; correct answers get no penalty | |
| attempts | a challenge counts toward progress at most once per game | no double progress |
| attempts | can't delete a challenge that has attempts | keeps history meaningful |
| votes | one vote per player per round; both players in the same room | |
| results | escape win needs ≥ 8 solves; reason must match winner | proposal's win rules |
| all | deleting a room deletes its players, roles, attempts and votes, but **not** its result | "delete completed sessions" + "history persists" |

**Not enforced by the database (left to the server code):**
- **max 4 players per room**
- **max 3 sabotages per game**
- **attempt limits**

These need counting across rows, and some of the rules aren't decided yet. Every
attempt is saved, so any limit can be added later.

---

## 4. Open questions for teammates (not assumed into the database)

> **Status (Dec 8):** most of these were answered later and are kept below as history.
> - **Sabotage, scores, phase timers:** built in migration 0002 for the team's round engine (`sabotage_actions`, `round_outcomes`, `final_scores`, `sessions.phase_deadline`); timers come from `CODEMAFIA_PHASE_SECONDS`.
> - **Penalty and attempt limits:** −15 s; shared team tries (2 multiple choice / 3 number, max 1 per player) are the one proposed rule change.
> - **Self-votes:** the team's round engine rejects them (`INELIGIBLE_CANDIDATE`). The team's own database also has a CHECK for it; this database doesn't yet (optional follow-up).
> - **"Exactly one of each role":** still not a database trigger; Jiya's session code assigns the four roles when the game starts; the database only guarantees "at most one" of each.

| Owner | Question | What the database does for now |
|---|---|---|
| Jiya | "Exactly one of each role" needs a trigger that blocks starting the game unless the room has 4 players + 4 roles. OK to add? | **Not added.** Uniqueness only guarantees "at most one". |
| Jiya | (Answered by her Week 1 docs) role names, SHA-256 hex, room-code alphabet without I/O/0/1 | Matches; our A-Z0-9 rule accepts her codes |
| Everyone | "Can I use one phase column for the whole game?" | One `phase` + `current_round`; Jiya's "lifecycle status" is worked out from the phase (see section 6) |
| Priyanshi | What to save per vote/round? Self-voting allowed? Puzzles only during CHALLENGE? | Self-votes **allowed**; nothing else stored |
| Michael | Sabotage fields/action names; scoring rules | No sabotage table yet; `score` left empty |
| Team | Timer lengths for every phase; wrong-answer penalty amount; attempt limits (incl. a possible Mafia guess limit) | Columns exist, values not set |

## 5. Session adapter (connects Jiya's code to these tables)

`backend/app/db/session_adapter.py` implements Jiya's persistence contract
(`backend/app/sessions/repository.py`, copied **unchanged** from her commit `a04e641`).
Her service uses it like this (Michael's app would do this at startup):

```python
from backend.app.db.base import make_engine
from backend.app.db.session_adapter import PostgresSessionRepository
from backend.app.sessions import SessionService          # Jiya's code (after merge)

service = SessionService(PostgresSessionRepository(make_engine(DATABASE_URL)))
```

| Her contract | How the adapter does it |
|---|---|
| `transaction()` | One connection; commit on success, roll back on any error, always closes. A commit failure is raised as `RepositoryError`. |
| `get_room(code, lock=...)` | `SELECT ... FOR UPDATE` (exclusive) or `FOR SHARE` (shared), then reads fresh data |
| Error types | `uq_sessions_room_code` → `RoomCodeCollision`; `pk_sessions`, `pk_players`, `uq_players_token_hash` → `IdentityCollision`; failed "still WAITING?" → `StateConflict`; anything else → `RepositoryError`. Messages never include SQL, tokens or constraint names. |
| `start_game` | Refuses if roles already exist, then a conditional `UPDATE ... WHERE phase = 'WAITING'` to SABOTAGE / round 1 / `started_at`, then inserts the 4 roles, all in one transaction. Phase timers (`phase_started_at`, `phase_deadline`) are left to Priyanshi's phase engine. |
| `Room.host_player_id` | The player with `is_host = true` (one host per room is a database rule) |
| `list_players` | Ordered by `joined_at`, then `id` (stable); includes eliminated players |
| Lifecycle status | Worked out from `phase`: WAITING = lobby, GAME_OVER = finished, otherwise in progress (Priyanshi's frontend does the same) |

Tested against real PostgreSQL in `backend/tests/test_session_adapter.py`, including
8 simultaneous joins (only 3 get in), 2 simultaneous starts (only 1 wins), lock
behavior, rollback on errors, and data surviving an app restart.
The join/start tests **simulate** Jiya's service steps; testing her real `SessionService`
with this adapter is planned for **Week 3 (integration)**.

## 6. Notes for merging with the team repo

- `backend/app/sessions/__init__.py` here is a placeholder; Jiya's real one replaces it.
- Both repos have `backend/tests/conftest.py`: combine them (no fixture names clash).
- Michael's CI (Python 3.12) only installs `pytest` and has no PostgreSQL. These tests
  need `pip install -r requirements.txt`, a PostgreSQL service and `TEST_DATABASE_URL`.
- `players_snapshot` entries should include `player_id`: to be **required in the server-side
  results schema** when results are implemented/integrated (the database only documents it).
- Frontend names allow 2–16 characters but Jiya's server allows 1–40; the database
  accepts the server's range. Worth agreeing on one rule as a team.

## 7. Migration 0002: round engine support (Week 3/4)

Jiya's round engine (copied **unchanged** from the team's `main`) needs a few more things.
The team added them in its raw-SQL migrations `003_round_engine` and `004_final_scores`;
the database is Gabriella's task (tracker CM-11-GA-1), so the redo adds the same things in
Alembic `0002_round_engine`:

| Added | What it's for |
|---|---|
| `sessions.state_version` | Goes up by 1 on every change, so a tab can ignore an older snapshot |
| `players.last_seen_at` | Last time a player's tab checked in; the game screen shows "disconnected" after ~10 s |
| `sabotage_actions` | One Mafia sabotage per round at most (HIDE_CLUE / REDUCE_TIME) |
| `round_outcomes` | How each round's vote ended (votes cast, who was eliminated) |
| `final_scores` | Each player's score for a finished game |

**Already there from 0001:** `phase_started_at`, `phase_deadline`, `players.eliminated_in_round`.

**One timer column (Gabriella's decision):** during CHALLENGE, `sessions.phase_deadline` is the shared challenge timer. The team keeps a separate `challenge_timers` table (from Gabriella's original Week 2).

**Scores:** winning side +100 each, plus 10 per challenge the player solved (counted solve). This is the same rule as the team, but calculated in Python (`backend/app/db/scores.py`) instead of a database trigger. Both ways a game can end (escape, vote) call that one helper.

The engine's storage is `backend/app/db/game_adapter.py`. `backend/app/game/postgres.py` is only a bridge, so that Jiya's unchanged `service.py` can import it.

Update an existing dev database with: `alembic upgrade head`.

---

## 8. Where things live

| File | What it is |
|---|---|
| `backend/migrations/versions/0001_initial_schema.py` | Builds the 7 tables (the real source of truth) |
| `backend/app/db/models.py` | The same tables as Python classes (tested to match) |
| `backend/app/db/enums.py` | The allowed-value lists |
| `backend/app/challenges/challenges.json` | The 10 challenges, including answers, hints and explanations |
| `backend/app/challenges/loader.py` | Checks the JSON and builds database rows |
| `backend/app/challenges/answers.py` | Answer clean-up rules (shared with the Week 2 checker) |
| `backend/app/challenges/public.py` | The only safe way to send challenges to players |
| `backend/app/db/seed.py` | Loads/updates the challenges |
| `backend/app/db/session_adapter.py` | Jiya's session feature ↔ our tables |
| `backend/app/sessions/repository.py` | Jiya's contract, copied unchanged (do not edit here) |
| `backend/tests/` | All database and content tests |
