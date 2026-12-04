"""D1 query adapter for the intranet copy of the workbench."""
import json
import os
import sys
from pathlib import Path

try:
    from pysqlite3 import dbapi2 as sqlite
except ImportError:
    import sqlite3 as sqlite
if sqlite.sqlite_version_info < (3,35,0):
    raise RuntimeError('SQLite >= 3.35 is required; install pysqlite3 or use a newer Python build')


def open_database():
    os.umask(0o077)
    db = sqlite.connect(os.environ["WORKBENCH_DB"], timeout=10)
    db.row_factory = sqlite.Row
    db.execute("PRAGMA foreign_keys=ON")
    migrations = Path(os.environ["WORKBENCH_SOURCE"]) / "drizzle"
    db.execute("CREATE TABLE IF NOT EXISTS lan_migrations (name TEXT PRIMARY KEY)")
    for path in sorted(migrations.glob("*.sql")):
        if db.execute("SELECT 1 FROM lan_migrations WHERE name=?", (path.name,)).fetchone():
            continue
        with db:
            db.execute("BEGIN IMMEDIATE")
            for statement in path.read_text().split("--> statement-breakpoint"):
                if statement.strip():
                    db.execute(statement)
            db.execute("INSERT INTO lan_migrations VALUES (?)", (path.name,))
    return db


def seed(db, data):
    with db:
        db.execute("BEGIN IMMEDIATE")
        if db.execute("SELECT 1 FROM accounts LIMIT 1").fetchone():
            raise ValueError("destination already initialized")
        for name in ("accounts", "bugs"):
            columns = [r["name"] for r in db.execute("PRAGMA table_info(" + name + ")")]
            sql = "INSERT INTO {} ({}) VALUES ({})".format(
                name, ",".join(columns), ",".join("?" for _ in columns))
            db.executemany(sql, ([row[key] for key in columns] for row in data[name]))


if __name__ == "__main__":
    db = open_database()
    if sys.argv[1:] == ["--seed"]:
        seed(db, json.load(sys.stdin))
    else:
        for line in sys.stdin:
            try:
                with db:
                    db.execute("BEGIN")
                    result = [[dict(row) for row in db.execute(sql, args)]
                              for sql, args in json.loads(line)]
                print(json.dumps({"rows": result}), flush=True)
            except Exception as error:
                print(json.dumps({"error": type(error).__name__}), flush=True)
