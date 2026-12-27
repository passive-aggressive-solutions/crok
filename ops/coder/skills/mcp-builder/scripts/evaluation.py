#!/usr/bin/env python3
"""Print the questions in an evaluation file.

This local copy does not call a model and does not open a network connection.
Answer the questions in the current session.
"""

import sys
import xml.etree.ElementTree as ET
from pathlib import Path


def questions(path: Path) -> list[tuple[str, str]]:
    root = ET.parse(path).getroot()
    rows: list[tuple[str, str]] = []
    for pair in root.findall(".//qa_pair"):
        question = pair.findtext("question") or ""
        answer = pair.findtext("answer") or ""
        question = question.strip()
        answer = answer.strip()
        if question:
            rows.append((question, answer))
    return rows


def main() -> int:
    if len(sys.argv) != 2:
        print("Usage: python evaluation.py eval.xml", file=sys.stderr)
        return 2
    path = Path(sys.argv[1])
    if not path.is_file():
        print("Evaluation file not found.", file=sys.stderr)
        return 1
    rows = questions(path)
    if not rows:
        print("No questions in that file.", file=sys.stderr)
        return 1
    for index, (question, answer) in enumerate(rows, start=1):
        print(f"{index}. {question}")
        if answer:
            print(f"   expected: {answer}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
