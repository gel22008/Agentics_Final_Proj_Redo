# CodeMafia: Escape the System (Gabriella's redo)

CSE 4095 Agentic Programming, team project. This repository is **Gabriella Luciani's redo of her own section** of the team game: the database, the 10 challenges, the challenge engine and the challenge screen. It was rebuilt week by week against the original tracker tasks (CM-11-GA … CM-14-GA), then connected to the team's code, which is copied in **unchanged**. The team's graded app lives in [jgb23002/CodeMafia](https://github.com/jgb23002/CodeMafia); improvements from here are proposed to it in a separate pull request.

## What the game is
Four players join a room with a code. One is secretly the Mafia. Each round has five phases (Sabotage → Challenge → Discussion → Voting → Results). The team escapes by solving **8 of the 10** challenges (one coding + one escape puzzle per round) or by voting out the Mafia. The Mafia wins if neither happens by round 5.

## Main features (this repo)
- **10 challenges** (C1, C3, C5, C8, C10 coding; E2, E3, E6, E7, E10 escape), each with a title, background, code with line numbers, a hint, an explanation and a difficulty
- **Two answer types:** multiple choice (A–D buttons) and numbers compared by value (`6.0` = `6`). A wrong-format answer costs nothing
- **Server-side checking only:** answer keys never reach the browser (allow-listed responses, a test that scans every response, and a build check)
- **Shared 120 s round timer**, −15 s per wrong answer (never earlier than "now"), shown on every player's screen
- **Shared team tries** (2 for multiple choice, 3 for numbers, max 1 per player). This is the one *proposed* rule change: the team's rule is 3 tries per player
- A correct answer to an already-solved challenge gets a positive reply but is **never counted twice** (enforced in the service and in the database)
- **The team's round engine, sessions, results and game screen**, unchanged, running on this database through small adapters. The challenge slot inside Jiya's game screen is this repo's challenge screen

## Technologies
React 18 + TypeScript + Vite (frontend) · Python 3.13 + FastAPI (backend) · PostgreSQL 18 + SQLAlchemy 2 + Alembic (database) · Pytest, Vitest, Playwright (tests).

## Run it locally (Windows PowerShell, from this folder)
```powershell
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
copy .env.example .env            # then put your own PostgreSQL password in .env (never commit it)
alembic upgrade head
python -m backend.app.db.seed
pytest -q                          # backend tests (uses TEST_DATABASE_URL)

# API (window 1). Short phases for a quick game:
$env:CODEMAFIA_PHASE_SECONDS="15,120,30,30,8"
uvicorn backend.app.main:create_app --factory --reload

# Frontend (window 2)
cd frontend
npm install
npm run dev                        # http://localhost:5173, open 4 tabs = 4 players
npm test                           # frontend tests
npm run build                      # production build + "no answers in the build" check
```
Settings (same names as the team app): `CODEMAFIA_PHASE_SECONDS`, `CODEMAFIA_CORS_ORIGINS`, `CODEMAFIA_MAX_BODY_BYTES` (default 16 KB). Dev helper: `python -m backend.app.dev open-challenge ROOMCODE --round 1` (`--reset` forgets that round's answers, testing only).

**Sample data:** the seed loads the 10 challenges. Rooms and players are created in the app; there are no accounts or passwords.

## What changed compared with the original team code
| Area | Team original | This redo |
|---|---|---|
| Challenges | CM01–CM10, one-line prompts, free text | 10 class-material challenges with code, hints, explanations |
| Answer types | Free text | Multiple choice or number (by value) |
| Tries | 3 per player | Shared 2/3 per team, 1 per player (**proposed**) |
| Already solved | Refused | Positive reply, never counted |
| Answer keys | Hidden from the board | Allow-list + response-scan test + build check |
| Time zones | Bug (database local time) | UTC everywhere, tested in New York time |
| Database tooling | Raw SQL + own runner | SQLAlchemy + Alembic, every rule named and tested |
| Security middleware | Request-size limit + headers | Same file, copied unchanged |

## Test evidence
- Backend: **167 pytest tests** (Dec 5), plus the Dec 8 security tests in `backend/tests/test_middleware.py`. Real PostgreSQL: schema rules, seed, persistence across a restart, 8 simultaneous joins, 4 correct answers at once (1 counted), 7th + 8th solve at once (one result), no-key-leak scan, round engine, voting and sabotage.
- Frontend: **251 Vitest tests** (Dec 5), plus the Dec 8 B3/B7 checks. Typecheck clean; `npm run build` reports "no answers in the built files".
- Package audits: `pip-audit`: no known vulnerabilities; `npm audit`: remaining warnings are build/test tools only (see `docs/ISSUE_LOG.md`).
- Problems found and fixed: [docs/ISSUE_LOG.md](docs/ISSUE_LOG.md). Database design: [DATABASE.md](DATABASE.md).

## Known limitations
- No user accounts: players are per room (the team MVP's "no login" decision).
- The browser updates by polling (1 s during challenges), so another player's −15 s can appear up to a second late. The server is always the referee.
- The challenge time limits are design estimates; they haven't been playtested with real players yet.
- The Playwright browser tests (`frontend/e2e`) are being rewritten for the multiple-choice/number screen.
- This repo is not deployed; the team app is (see the team repo).

## AI use
Built with Claude (Anthropic) step by step. Gabriella made the design decisions, reviewed every change before it was committed, ran all the tests on her own computer, and recorded the decisions and the bugs found along the way.
