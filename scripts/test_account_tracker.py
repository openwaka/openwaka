"""Offline checks for the account-tracker digest script."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

TRACKER = Path(__file__).resolve().parents[1] / "skills/account-tracker/scripts/tracker.py"


def ig_post(i, day, likes, comments=0):
    return {"owner": "brand", "taken_at": f"2026-12-{day:02}T10:00:00Z", "kind": "reel", "caption": f"post {i}",
            "likes": likes, "comments": comments, "url": f"https://www.instagram.com/p/{i}/"}


def run_file(calls):
    """A Setall-saved aisa_run result."""
    return {"calls": [{"tool": tool, "ok": True, "costUsd": 0.001, "data": data} for tool, data in calls]}


class AccountTrackerDigest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())

    def write(self, name, doc):
        path = self.dir / name
        path.write_text(json.dumps(doc), encoding="utf-8")
        return str(path)

    def digest(self, *runs, extra=()):
        out = subprocess.run([sys.executable, "-B", str(TRACKER), "digest", *runs, "--since", "2026-12-01",
                              "--until", "2026-12-07", "--collected", "2026-12-07", "--snapshot",
                              str(self.dir / "snapshot.json"), "-o", str(self.dir / "spec.json"), *extra],
                             capture_output=True, text=True, check=True).stdout
        spec = json.loads((self.dir / "spec.json").read_text(encoding="utf-8"))
        return out, {s["name"]: s for s in spec["sheets"]}

    def test_outliers_change_and_not_checked(self):
        # Baseline: 7 posts (median 150); the in-window 400 is 2.7x, the 200 is under 2x.
        posts = [ig_post(1, 6, 400), ig_post(2, 5, 200), ig_post(3, 1, 100), ig_post(4, 1, 110),
                 ig_post(5, 1, 140, 10), ig_post(6, 1, 150)] + [ig_post(7, 1, 100)]
        posts[-1]["taken_at"] = "2026-11-20T10:00:00Z"  # outside the window, still part of the baseline
        stage1 = self.write("s1.json", run_file([
            ("crawl4ai.instagram-user-profile", {"rows": [{"username": "brand", "full_name": "Brand", "followers": 1100,
                                                           "is_verified": True, "profile_url": "https://ig/brand"}]}),
            ("crawl4ai.instagram-user-profile", {"rows": [{"username": "brand_fake", "full_name": "x", "followers": 3}]}),
            ("crawl4ai.youtube-channel-profile", {"rows": [], "data": {"meta": {"warnings": ["no channel (404)"]}}}),
        ]))
        stage2 = self.write("s2.json", run_file([("crawl4ai.instagram-user-posts", {"rows": posts})]))
        previous = self.write("prev.json", {"accounts": {"Instagram:brand": {"followers": 1000, "collected": "2026-11-30"}}})
        watch = self.write("watch.json", [{"platform": "Instagram", "handle": "@Brand"},
                                          {"platform": "YouTube", "handle": "@brand"}])

        out, sheets = self.digest(stage1, stage2, extra=["--previous", previous, "--watchlist", watch])

        self.assertIn("NOT CHECKED (no data): YouTube @brand", out)
        self.assertIn("followers 1,100 (+100 since 2026-11-30)", out)
        self.assertIn("posts 6/7 | median 150 | outliers 1", out)
        self.assertIn("biggest follower gain (%): Instagram brand (+10.0%)", out)
        accounts = sheets["Accounts"]["rows"]
        self.assertEqual([row[1] for row in accounts], ["brand"])  # the look-alike profile is dropped
        self.assertEqual([row[-1] for row in sheets["Outliers"]["rows"]], ["https://www.instagram.com/p/1/"])
        self.assertEqual(sheets["Outliers"]["rows"][0][5], 2.7)
        snapshot = json.loads((self.dir / "snapshot.json").read_text(encoding="utf-8"))
        self.assertEqual(snapshot["accounts"]["Instagram:brand"], {"followers": 1100, "collected": "2026-12-07",
                                                                   "newest_post": "2026-12-06"})

    def test_thin_baseline_and_platform_ids(self):
        notes = [{"id": f"n{i}", "display_title": f"note {i}", "create_time": 1796600000 - i * 86400, "likes": 50 * i,
                  "comments_count": 1, "collected_count": 9, "user": {"userid": "u1"}} for i in range(1, 4)]
        search = {"data": {"data": {"users": [{"id": "u1", "name": "品牌", "sub_title": "粉丝 31.6万",
                                               "red_official_verified": True}]}}}
        run = self.write("xhs.json", run_file([("get_tikhub_xiaohongshu_app_v2_search_users", search),
                                               ("get_tikhub_xiaohongshu_app_v2_get_user_posted_notes",
                                                {"data": {"data": {"notes": notes}}})]))
        out, sheets = self.digest(run)
        # Shown by name, follower count from the rounded search figure, no outlier check under 5 posts.
        self.assertIn("Xi 品牌", out)
        self.assertIn("followers ~316,000", out)
        self.assertIn("Baseline under 5 posts", out)
        self.assertEqual(sheets["Outliers"]["rows"], [])
        self.assertIn("follower change: none", out)


if __name__ == "__main__":
    unittest.main()
