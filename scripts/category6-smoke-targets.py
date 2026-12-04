#!/usr/bin/env python3
"""Select real observed addresses for the bounded Category 6 API smoke test."""
import sqlite3, sys
from pathlib import Path
if len(sys.argv)!=2:
    raise SystemExit("usage: category6-smoke-targets.py PARTICIPANT_ROOT")
p=Path(sys.argv[1]).resolve()/"participant.sqlite"
with sqlite3.connect(p.as_uri()+"?mode=ro",uri=True) as db:
    db.execute("PRAGMA query_only=ON")
    pair=db.execute("SELECT a,b,mint FROM coentry ORDER BY slot DESC,a,b,mint LIMIT 1").fetchone()
    if pair is None:
        raise SystemExit("No observed co-entry witness; cannot select a real pair.")
    print(*pair)
