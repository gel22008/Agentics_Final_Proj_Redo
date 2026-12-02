# CodeMafia: Escape the System (Gabriella's redo)

CSE 4095 Agentic Programming, team project. This repo is Gabriella Luciani's redo of her
section (database + challenges), built week by week and compared with the team repo at
the end.

**Week 1 (this folder so far):** PostgreSQL schema (7 tables), SQLAlchemy models, Alembic
migration, the 10 challenges, a seed script, database tests, and the PostgreSQL
adapter that connects Jiya's session feature to the tables.

**Week 2 (Batch A, backend):** the challenge engine. Jiya's Week 1 session code is copied
unchanged into `backend/app/sessions/`; `backend/app/main.py` is a small stand-in app (Michael
owns the team's real one). Rules: 120 s per round, −15 s per wrong answer, shared team tries
(2 multiple choice / 3 number), max 1 try per player, a correct answer to a solved challenge
is confirmed but never counted, and 8 unique solves = escape.

**Week 2 (Batch B, frontend):** Priyanshi's Week 1 frontend (copied) + the challenge screen.
See [frontend/README.md](frontend/README.md).

Setup, table descriptions and open questions: see **[DATABASE.md](DATABASE.md)**.

Run the API and open a round (no round engine in the redo yet):
```powershell
uvicorn backend.app.main:create_app --factory --reload
python -m backend.app.dev open-challenge ROOMCODE --round 1
```
API docs while it runs: http://127.0.0.1:8000/docs

Play it (second terminal):
```powershell
cd frontend
npm install
npm run dev      # http://localhost:5173 ; open 4 tabs = 4 players
```

Quick start (Windows PowerShell, from this folder):
```powershell
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
copy .env.example .env        # then put your postgres password in .env
alembic upgrade head
python -m backend.app.db.seed
pytest -v
```

AI use: drafted with Claude (Anthropic) step by step; every file is reviewed, run and
tested by Gabriella before it is committed.
