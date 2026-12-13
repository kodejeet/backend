#!/usr/bin/env python3
"""Talk through a backend problem, compare with the lesson, and grade my recall."""
import argparse
from datetime import date, timedelta
import json
import os
from pathlib import Path
import random
import re
import tempfile
from textwrap import fill

ROOT = Path(__file__).resolve().parent
COURSES = {"notes": "notes", "labs": "code", "capstones": "capstones"}
INTERVALS = (1, 3, 7, 14, 30)
CARD = re.compile(
    r"^\*\*My prediction\*\* — (.*?)\n\n"
    r"<details><summary>Check my reasoning</summary>\n\n"
    r"(.*?)\n\n</details>", re.MULTILINE | re.DOTALL
)


def deck(subject):
    cards = {}
    for group, folder in COURSES.items():
        if subject not in ("all", group):
            continue
        pattern = "[0-9][0-9]-*.md" if group == "notes" else "[0-9][0-9]-*/README.md"
        paths = sorted((ROOT / folder).glob(pattern))
        if not paths:
            raise ValueError(f"No lessons in {folder}")
        for path in paths:
            matches = CARD.findall(path.read_text(encoding="utf-8"))
            if len(matches) != 1:
                raise ValueError(f"Expected one review question in {path}")
            key = path.relative_to(ROOT).as_posix()
            cards[key] = tuple(" ".join(part.split()) for part in matches[0])
    return cards


def load(path):
    if not path.exists():
        return {}
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("Expected a progress object")
    for entry in data.values():
        if (not isinstance(entry, dict) or type(entry.get("level")) is not int
                or not 0 <= entry["level"] <= len(INTERVALS)
                or not isinstance(entry.get("due"), str)):
            raise ValueError("Invalid progress entry")
        date.fromisoformat(entry["due"])
    return data


def save(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as tmp:
        json.dump(data, tmp, indent=2, sort_keys=True)
        tmp.write("\n")
    os.replace(tmp.name, path)


def update(previous, understood, today):
    level = min(previous + 1, len(INTERVALS)) if understood else 0
    days = INTERVALS[level - 1] if level else 0
    return {"level": level, "due": (today + timedelta(days=days)).isoformat()}


def session(cards, count, path, replay):
    progress = load(path)
    today = date.today()
    due = [key for key in cards if key in progress and progress[key]["due"] <= today.isoformat()]
    new = [key for key in cards if key not in progress]
    random.shuffle(due)
    random.shuffle(new)
    keys = due + new
    if replay:
        keys = list(cards)
        random.shuffle(keys)
    keys = keys[:count]
    if not keys:
        print("Caught up. Use --replay to review early.")
        return
    for i, key in enumerate(keys, 1):
        question, answer = cards[key]
        print(f"\n[{i}/{len(keys)}] {key}")
        print(fill(question, width=78, break_on_hyphens=False))
        if input("My guess (Enter to reveal, /q to leave) > ").strip() == "/q":
            return
        print("\n" + fill(answer, width=78, break_on_hyphens=False))
        while True:
            choice = input("[a]gain  [g]ot it  [s]kip  [q]uit > ").strip().lower()
            if choice in ("q", "s", "a", "g"):
                break
        if choice == "q":
            return
        if choice == "s":
            continue
        level = progress.get(key, {}).get("level", 0)
        progress[key] = update(level, choice == "g", today)
        save(path, progress)
        print("Next review", progress[key]["due"] if choice == "g" else "in the next session")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("subject", nargs="?", choices=["all", *COURSES], default="all")
    parser.add_argument("-n", "--count", type=int, default=5)
    parser.add_argument("--list", action="store_true", help="check and list chapter paths")
    parser.add_argument("--replay", action="store_true", help="include cards not due yet")
    parser.add_argument("--topic", help="match text in a lesson path or question")
    args = parser.parse_args()
    if args.count <= 0:
        parser.error("Choose at least one question.")
    try:
        cards = deck(args.subject)
        if args.topic:
            term = args.topic.casefold()
            cards = {key: card for key, card in cards.items()
                     if term in (key + " " + card[0]).casefold()}
            if not cards:
                parser.error("No matches. Try --list to see the lesson paths.")
        if args.list:
            print(*cards, sep="\n")
            print(len(cards), "questions")
        else:
            session(cards, args.count, ROOT / ".study-progress.json", args.replay)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    except (EOFError, KeyboardInterrupt):
        print("\nSession ended.")


if __name__ == "__main__":
    main()
