"""The fixed lists of allowed values. The database CHECK rules are built from these,
so the Python code and the database can never disagree.

Agreed with the team (group chat):
  * PHASES: exact names from Jiya.
Taken from the proposal, NOT yet confirmed by teammates (marked ASSUMED in DATABASE.md):
  * ROLES (Jiya's section), WINNERS / WIN_REASONS (Michael's section).
"""

PHASES = ("WAITING", "SABOTAGE", "CHALLENGE", "DISCUSSION", "VOTING", "ROUND_RESULTS", "GAME_OVER")
ROLES = ("MAFIA", "DETECTIVE", "HACKER", "CIVILIAN")
CHALLENGE_KINDS = ("CODING", "ESCAPE")
ANSWER_TYPES = ("NUMBER", "CHOICE", "TEXT")  # TEXT is reserved for later; no challenge uses it yet
DIFFICULTIES = ("EASY", "MEDIUM", "HARD")
WINNERS = ("NON_MAFIA", "MAFIA")
# Names from Jiya's API.md section 10 (Results): ROUND_LIMIT = round 5 ended,
# MAFIA_PARITY = only one non-Mafia player left.
WIN_REASONS = ("ESCAPED", "MAFIA_ELIMINATED", "ROUND_LIMIT", "MAFIA_PARITY")

# Week 3/4 (migration 0002): the two sabotage actions, names from Michael's sabotage.py.
SABOTAGE_ACTIONS = ("HIDE_CLUE", "REDUCE_TIME")

MAX_ROUNDS = 5
FIRST_ELIMINATION_ROUND = 3
TOTAL_CHALLENGES = 10


def sql_in(column: str, values: tuple[str, ...]) -> str:
    """Build a SQL rule like: phase IN ('WAITING', 'SABOTAGE', ...)"""
    quoted = ", ".join(f"'{v}'" for v in values)
    return f"{column} IN ({quoted})"
