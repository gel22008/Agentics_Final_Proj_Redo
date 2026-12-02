"""Challenge-phase rules in one place (all decided Dec 2, see the planning notes)."""

import os

# How long the CHALLENGE phase lasts. The team's value is 120 s (PR #23).
# It's a setting so it can change for demos/playtests without editing code.
CHALLENGE_SECONDS = int(os.environ.get("CODEMAFIA_CHALLENGE_SECONDS", "120"))

# A wrong answer takes this much time off the round's shared deadline
# (never earlier than "now").
WRONG_ANSWER_PENALTY_SECONDS = 15

# Tries are SHARED by the whole team, per challenge. When they run out the challenge closes.
# Multiple choice gets fewer, because guessing is easier.
TEAM_TRIES = {"CHOICE": 2, "NUMBER": 3, "TEXT": 3}

# Mafia safeguard (decision D5-M, option C): each player may use at most this many of
# the team's tries on one challenge, so the Mafia can waste at most one.
TRIES_PER_PLAYER = 1

# 8 unique solves out of 10 = the non-Mafia players escape.
ESCAPE_TARGET = 8
TOTAL_CHALLENGES = 10
