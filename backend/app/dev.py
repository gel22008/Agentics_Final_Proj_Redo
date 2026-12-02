"""Developer commands (decision D8). The redo has no round engine yet, so this is how a
started game gets into the CHALLENGE phase for testing and playing.

    python -m backend.app.dev open-challenge ABC234 --round 1
    python -m backend.app.dev open-challenge ABC234 --round 2 --seconds 300
    python -m backend.app.dev open-challenge ABC234 --round 1 --reset    (replay: forgets round 1's answers)

It uses your DEV database (DATABASE_URL), never the test one.
"""

import argparse
import sys

from backend.app.challenges.service import ChallengeService
from backend.app.db.base import make_engine
from backend.app.db.challenge_adapter import PostgresChallengeRepository
from backend.app.sessions.service import SessionError


def main(argv: list[str] | None = None, *, engine=None) -> int:
    parser = argparse.ArgumentParser(prog="python -m backend.app.dev")
    commands = parser.add_subparsers(dest="command", required=True)
    open_cmd = commands.add_parser("open-challenge", help="Put a started room into the CHALLENGE phase.")
    open_cmd.add_argument("room_code")
    open_cmd.add_argument("--round", type=int, required=True, dest="round_number")
    open_cmd.add_argument("--seconds", type=int, default=None, help="Timer length (default: the 120 s setting)")
    open_cmd.add_argument("--reset", action="store_true", help="Forget this round's answers in this room (testing only)")
    args = parser.parse_args(argv)

    if engine is None:
        from backend.app.config import database_url
        engine = make_engine(database_url())
    service = ChallengeService(PostgresChallengeRepository(engine), challenge_seconds=args.seconds)
    try:
        opened = service.open_challenge(args.room_code.strip().upper(), args.round_number, reset=args.reset)
    except SessionError as exc:
        print(f"Could not open the challenge phase: {exc.code}: {exc.message}", file=sys.stderr)
        return 1
    print(f"Room {opened['room_code']}: round {opened['round']} CHALLENGE is open "
          f"for {opened['seconds']} s (deadline {opened['deadline']}).")
    if args.reset:
        print(f"Reset: removed {opened['answers_removed']} saved answer(s) for round {opened['round']}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
