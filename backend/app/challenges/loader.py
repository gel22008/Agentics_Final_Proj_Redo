"""Read challenges.json, check it, and turn each challenge into database-ready values.

This file does NOT talk to the database. Keeping it separate means the content
checks can run even without PostgreSQL.
"""

import json
import re
import uuid
from pathlib import Path

from backend.app.challenges.answers import InvalidAnswerFormat, normalize_answer

CHALLENGES_FILE = Path(__file__).with_name("challenges.json")

# Fixed "namespace" UUID. uuid5(namespace, "C1") always gives the same UUID,
# on every computer, so all teammates' databases agree on challenge IDs.
# Never change this value: it would change every challenge ID.
CHALLENGE_NAMESPACE = uuid.UUID("a599be42-a62e-5f3c-b39f-899ea1e387b3")

KINDS = ("CODING", "ESCAPE")
DIFFICULTIES = ("EASY", "MEDIUM", "HARD")
ALLOWED_ANSWER_TYPES = {"CODING": ("NUMBER", "CHOICE"), "ESCAPE": ("CHOICE",)}

REQUIRED_KEYS = {
    "label", "kind", "category", "round_number", "title", "prompt",
    "answer_type", "accepted_answers", "hint", "explanation",
    "difficulty", "est_solve_seconds",
}
OPTIONAL_KEYS = {"background", "code", "options", "notes"}  # "notes" is for us, never stored

LABEL_PATTERN = re.compile(r"[CE][0-9]+")


class ChallengeDataError(ValueError):
    """challenges.json has a mistake in it."""


def challenge_uuid(label: str) -> uuid.UUID:
    """The permanent database ID for a challenge label like "C1"."""
    return uuid.uuid5(CHALLENGE_NAMESPACE, label)


def load_raw(path: Path = CHALLENGES_FILE) -> list[dict]:
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    return data["challenges"]


def _check_one(ch: dict) -> list[str]:
    label = ch.get("label", "?")
    problems = []
    missing = REQUIRED_KEYS - ch.keys()
    unknown = ch.keys() - REQUIRED_KEYS - OPTIONAL_KEYS
    if missing:
        problems.append(f"{label}: missing {sorted(missing)}")
    if unknown:
        problems.append(f"{label}: unknown keys {sorted(unknown)}")
    if missing:
        return problems

    if not LABEL_PATTERN.fullmatch(label):
        problems.append(f"{label}: label must look like C1 or E10")
    if ch["kind"] not in KINDS:
        problems.append(f"{label}: kind must be one of {KINDS}")
    elif label[0] != ch["kind"][0]:
        problems.append(f"{label}: C labels are CODING, E labels are ESCAPE")
    if ch["kind"] in ALLOWED_ANSWER_TYPES and ch["answer_type"] not in ALLOWED_ANSWER_TYPES[ch["kind"]]:
        problems.append(f"{label}: {ch['kind']} challenges must use {ALLOWED_ANSWER_TYPES[ch['kind']]}")
    if not (isinstance(ch["round_number"], int) and 1 <= ch["round_number"] <= 5):
        problems.append(f"{label}: round_number must be 1-5")
    if ch["difficulty"] not in DIFFICULTIES:
        problems.append(f"{label}: difficulty must be one of {DIFFICULTIES}")
    if not (isinstance(ch["est_solve_seconds"], int) and ch["est_solve_seconds"] > 0):
        problems.append(f"{label}: est_solve_seconds must be a positive whole number")
    for key in ("title", "prompt", "hint", "explanation"):
        if not str(ch[key]).strip():
            problems.append(f"{label}: {key} is empty")

    options = ch.get("options")
    option_ids = None
    if ch["answer_type"] == "CHOICE":
        if not options or len(options) < 2:
            problems.append(f"{label}: CHOICE needs at least 2 options")
        else:
            option_ids = [o.get("id") for o in options]
            if len(set(option_ids)) != len(option_ids):
                problems.append(f"{label}: option ids must be unique")
            if any(set(o.keys()) != {"id", "text"} for o in options):
                problems.append(f"{label}: each option must have exactly 'id' and 'text'")
    elif options is not None:
        problems.append(f"{label}: only CHOICE challenges have options")

    answers = ch["accepted_answers"]
    if not answers:
        problems.append(f"{label}: needs at least one accepted answer")
    for a in answers:
        try:
            normalize_answer(ch["answer_type"], a, option_ids)
        except InvalidAnswerFormat as e:
            problems.append(f"{label}: accepted answer {a!r} is invalid ({e})")
    return problems


def validate(challenges: list[dict]) -> None:
    """Raise ChallengeDataError listing every problem, or return quietly if all good."""
    problems = []
    for ch in challenges:
        problems += _check_one(ch)
    labels = [c.get("label") for c in challenges]
    if len(set(labels)) != len(labels):
        problems.append("labels must be unique")
    slots = [(c.get("kind"), c.get("round_number")) for c in challenges]
    if len(set(slots)) != len(slots):
        problems.append("each round needs exactly one CODING and one ESCAPE challenge (duplicate kind/round found)")
    if problems:
        raise ChallengeDataError("challenges.json problems:\n  " + "\n  ".join(problems))


def to_rows(challenges: list[dict]) -> list[dict]:
    """Turn validated JSON challenges into dicts that match the challenges table."""
    rows = []
    for ch in challenges:
        option_ids = [o["id"] for o in ch["options"]] if ch.get("options") else None
        rows.append({
            "id": challenge_uuid(ch["label"]),
            "label": ch["label"],
            "kind": ch["kind"],
            "category": ch["category"],
            "round_number": ch["round_number"],
            "title": ch["title"],
            "prompt": ch["prompt"],
            "background": ch.get("background"),
            "code": ch.get("code"),
            "answer_type": ch["answer_type"],
            "options": ch.get("options"),
            # Stored already cleaned up, so the Week 2 checker can compare directly.
            "accepted_answers": [normalize_answer(ch["answer_type"], a, option_ids) for a in ch["accepted_answers"]],
            "hint": ch["hint"],
            "explanation": ch["explanation"],
            "difficulty": ch["difficulty"],
            "est_solve_seconds": ch["est_solve_seconds"],
        })
    return rows


def load_challenge_rows(path: Path = CHALLENGES_FILE) -> list[dict]:
    raw = load_raw(path)
    validate(raw)
    return to_rows(raw)
