"""Offline check that social-trend-radar reads the X results AIsa returns today."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / "skills/social-trend-radar/scripts/radar.py"


def tweet(n, day, repost=False):
    return {"text": f"Agents at work {n}", "url": f"https://x.com/a/status/{n}", "createdAt": f"{day}T09:00:00.000Z",
            "isRetweet": repost, "author": {"handle": "a"},
            "metrics": {"likes": 10, "replies": 2, "retweets": 3, "quotes": 1, "views": 500, "bookmarkCount": 4}}


def call(tool, *tweets):
    return {"tool": tool, "ok": True, "costUsd": 0.014, "data": {"data": {"tweets": list(tweets)}}}


class SocialTrendRadarTest(unittest.TestCase):
    def test_reads_x_posts(self):
        run = {"calls": [
            call("twitter.search", tweet(1, "2026-12-20")),
            call("twitter.profiles.handle.tweets", tweet(2, "2026-12-21"), tweet(3, "2026-12-21", repost=True), tweet(4, "2026-11-01")),
            call("some.new_tool", tweet(5, "2026-12-20")),
        ]}
        with tempfile.TemporaryDirectory() as tmp:
            path, out = Path(tmp, "run.json"), Path(tmp, "posts.json")
            path.write_text(json.dumps(run))
            text = subprocess.run([sys.executable, "-B", str(SCRIPT), "posts", str(path), "--since", "2026-12-16", "--until",
                                   "2026-12-23", "-o", str(out)], check=True, capture_output=True, text=True).stdout
            rows = {r["url"][-1]: r for r in json.loads(out.read_text())["rows"]}
        self.assertIn("in-window posts=2", text)  # not the repost or the old post
        self.assertIn("cannot read some.new_tool results", text)
        self.assertEqual({k: rows["1"][k] for k in ("author", "date", "likes", "comments", "shares", "views", "saves")},
                         {"author": "a", "date": "2026-12-20", "likes": 10, "comments": 2, "shares": 4, "views": 500, "saves": 4})


if __name__ == "__main__":
    unittest.main()
