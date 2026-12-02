"""Checks on the challenge CONTENT. These don't need PostgreSQL at all.

Why: a typo in a question or answer key wouldn't crash anything; it would just make
the game unwinnable or unfair. Several tests actually SOLVE the puzzle in code to
prove the stored answer is right.
"""

import contextlib
import io
import itertools

import pytest

from backend.app.challenges.answers import InvalidAnswerFormat, normalize_answer
from backend.app.challenges.loader import challenge_uuid, load_challenge_rows, load_raw, validate
from backend.app.challenges.public import suggested_time_limit

ROWS = {r["label"]: r for r in load_challenge_rows()}
PICKED = {"C1", "C3", "C5", "C8", "C10", "E2", "E3", "E6", "E7", "E10"}


def test_file_passes_validation():
    validate(load_raw())  # raises with a list of problems if anything is wrong


def test_exactly_the_ten_picked_challenges():
    assert set(ROWS) == PICKED


def test_five_coding_five_escape_one_of_each_per_round():
    for rnd in range(1, 6):
        kinds = sorted(r["kind"] for r in ROWS.values() if r["round_number"] == rnd)
        assert kinds == ["CODING", "ESCAPE"], f"round {rnd} has {kinds}"


def test_escape_puzzles_are_all_multiple_choice():
    for r in ROWS.values():
        if r["kind"] == "ESCAPE":
            assert r["answer_type"] == "CHOICE", r["label"]


def test_every_choice_answer_is_one_of_its_options():
    for r in ROWS.values():
        if r["answer_type"] == "CHOICE":
            ids = [o["id"] for o in r["options"]]
            assert all(a in ids for a in r["accepted_answers"]), r["label"]


def test_correct_letters_are_spread_out():
    """If every answer were 'A', players could just guess A."""
    letters = [r["accepted_answers"][0] for r in ROWS.values() if r["answer_type"] == "CHOICE"]
    assert max(letters.count(x) for x in set(letters)) <= len(letters) // 2


def test_every_challenge_has_hint_explanation_difficulty_and_estimate():
    for r in ROWS.values():
        assert r["hint"].strip() and r["explanation"].strip(), r["label"]
        assert r["difficulty"] in ("EASY", "MEDIUM", "HARD")
        assert r["est_solve_seconds"] > 0


def test_no_placeholders_left():
    for r in ROWS.values():
        for field in ("prompt", "background", "explanation", "hint"):
            assert "PENDING" not in (r[field] or ""), f"{r['label']}.{field} still has a placeholder"


def test_ids_come_from_labels_and_never_change():
    for label, r in ROWS.items():
        assert r["id"] == challenge_uuid(label)
    # Pinned value: if this ever fails, someone changed the namespace and every ID changed.
    assert str(challenge_uuid("C1")) == "3ef383f9-eece-5ec6-a6bf-7ff5d61c62da"


# ---------- C1: the line-number question ----------

def test_c1_line_numbers_count_blank_lines_and_bug_is_on_line_6():
    code = ROWS["C1"]["code"]
    lines = code.split("\n")
    assert lines[0].strip() != "", "code must not start with a blank line (that would make it line 7)"
    assert lines[-1].strip() != "", "code must not end with a blank line"
    assert lines[1] == "" and lines[4] == "", "lines 2 and 5 are the blank lines"
    # 1-based numbering, blank lines INCLUDED:
    buggy = [n for n, line in enumerate(lines, start=1) if "test_size=0.80" in line]
    assert buggy == [6]
    assert ROWS["C1"]["accepted_answers"] == ["6"]
    # For comparison: if blank lines were skipped, the bug would look like line 4.
    non_blank = [line for line in lines if line.strip()]
    assert [n for n, line in enumerate(non_blank, start=1) if "test_size" in line] == [4]


# ---------- solve the puzzles for real ----------

def test_c8_running_the_code_really_prints_3():
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        exec(ROWS["C8"]["code"], {})  # our own fixed code, safe to run
    assert out.getvalue().strip() == "3" == ROWS["C8"]["accepted_answers"][0]


def test_e6_decoding_the_cipher_gives_target():
    secret = "WDUJHW"
    shift = len("MAE")
    decoded = "".join(chr((ord(ch) - ord("A") - shift) % 26 + ord("A")) for ch in secret)
    r = ROWS["E6"]
    correct_text = next(o["text"] for o in r["options"] if o["id"] == r["accepted_answers"][0])
    assert decoded == correct_text == "TARGET"


def test_e10_logic_grid_has_exactly_one_solution_and_it_is_cy():
    people = ["Ada", "Bash", "Cy", "Dot"]
    files = ["data.csv", "model.py", "split.py", "plot.py"]
    solutions = []
    for perm in itertools.permutations(files):
        who = dict(zip(people, perm))
        if not who["Ada"].endswith(".csv"):      # clue 1
            continue
        if who["Dot"] != "plot.py":              # clue 2
            continue
        if who["Bash"] == "split.py":            # clue 3
            continue
        solutions.append(who)
    assert len(solutions) == 1, solutions
    culprit = next(p for p, f in solutions[0].items() if f == "split.py")
    r = ROWS["E10"]
    assert culprit == next(o["text"] for o in r["options"] if o["id"] == r["accepted_answers"][0]) == "Cy"


def test_c3_shapes_math():
    rows, features, test_size = 250, 7, 0.20
    n_test = int(rows * test_size)
    expected = f"({rows - n_test}, {features}) ({n_test}, {features})"
    r = ROWS["C3"]
    assert next(o["text"] for o in r["options"] if o["id"] == r["accepted_answers"][0]) == expected


# ---------- answer clean-up rules ----------

@pytest.mark.parametrize("raw, expected", [
    ("6", "6"), (" 6 ", "6"), ("06", "6"), ("+6", "6"), ("-2", "-2"),
    # Dec 2: numbers are compared by value (matches the team's PR #25)
    ("6.0", "6"), ("6.00", "6"), ("6.", "6"), ("+6.0", "6"), ("-0", "0"), ("2.50", "2.5"), (".5", "0.5"),
])
def test_number_answers_that_are_accepted(raw, expected):
    assert normalize_answer("NUMBER", raw) == expected


@pytest.mark.parametrize("raw", ["six", "6 7", "", "   ", "1e3", "٦", "6,0", ".", "+", "6..0", "0x6"])
def test_number_answers_that_are_rejected_as_wrong_format(raw):
    """These get "Answer must be a number" (no try used, no penalty)."""
    with pytest.raises(InvalidAnswerFormat):
        normalize_answer("NUMBER", raw)


def test_choice_answers_ignore_spaces_and_capitals():
    assert normalize_answer("CHOICE", " b ", ["A", "B", "C", "D"]) == "B"
    with pytest.raises(InvalidAnswerFormat):
        normalize_answer("CHOICE", "E", ["A", "B", "C", "D"])


def test_three_quarters_rule_suggestions_are_drafts_only():
    assert suggested_time_limit(90) == 120
    assert suggested_time_limit(45) == 60
    assert suggested_time_limit(120) == 160
