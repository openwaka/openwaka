"""Offline checks for the demand-signal-finder scoring script (cases taken from the Calendly run)."""
import json
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / "skills/demand-signal-finder/scripts/signals.py"
TOPIC = r"calendly|cal\.com|schedul|booking|appointment"


def ts(day):
    return int(datetime.fromisoformat(day).replace(tzinfo=timezone.utc).timestamp())


def thread(tid, title, sub, day, comments=10, body=""):
    return {"id": tid, "title": title, "selftext": body, "subreddit": sub, "score": 5, "num_comments": comments,
            "created_utc": ts(day), "url": f"https://www.reddit.com/r/{sub}/comments/{tid}/x/"}


def tweet(n, text, day="2026-12-01", repost=False):
    return {"text": text, "url": f"https://x.com/a/status/{n}", "createdAt": f"{day}T09:00:00.000Z", "isRetweet": repost,
            "author": {"handle": "a"}, "metrics": {"likes": 3, "replies": 1, "retweets": 2, "quotes": 1, "views": 50}}


ASKS = [thread(f"a{i}", f"Best scheduling app for my {job}?", sub, day) for i, (job, sub, day) in enumerate([
    ("grooming shop", "smallbusiness", "2026-11-28"), ("tutoring", "tutors", "2026-11-20"),
    ("tax practice", "taxpros", "2026-09-15"), ("therapy practice", "therapists", "2026-02-04"),
    ("music lessons", "MusicTeachers", "2026-08-24"), ("pilates studio", "pilates", "2026-06-01"),
    ("handyman work", "smallbusinessowner", "2026-06-13"), ("Airbnb", "airbnb_hosts", "2026-11-05"),
    ("Shopify store", "shopify", "2026-06-24"),
])] + [thread("s1", "Finally ditching Calendly, what do you use?", "selfhosted", "2026-01-23")]
RUN = {"results": [
    {"tool": "get_reddit_search", "successful": True, "customer_cost_micros_usd": 1880, "data": {"posts": ASKS + [
        thread("l1", "I built a free Calendly alternative ($10 lifetime)", "SideProject", "2026-10-29"),
        thread("o1", "Calendly booking pages", "calendly", "2024-01-01"),  # outside the window
        thread("n1", "My cat photos", "cats", "2026-11-12"),  # off-topic
    ]}},
    {"tool": "twitter.search", "successful": True, "customer_cost_micros_usd": 28000, "data": {"data": {"tweets": [
        tweet(1, "10 repos that replace paid apps 1. Cal.com → Calendly 2. Penpot → Figma 3. Hoppscotch → Postman"),
        tweet(2, "10 repos that replace paid apps 1. Cal.com → Calendly 2. Penpot → Figma 3. Hoppscotch → Postman https://t.co/x"),
        tweet(3, "Hackers are looking for their Xmas bonus, if someone sends you a calendly ask questions first"),
        tweet(4, "What's the best email for the invite? " + "funnel playbook " * 80 + " reschedule"),
        tweet(5, "Anyone know a Calendly alternative?", repost=True),
    ]}}},
    {"tool": "get_reddit_post_comments", "successful": True, "customer_cost_micros_usd": 1880, "data": {
        "post": {"title": "Best scheduling app for my grooming shop?", "url": ASKS[0]["url"], "subreddit": "smallbusiness"},
        "comments": [
            {"body": "Mod note", "stickied": True, "score": 1, "url": "c0"},
            {"body": "I recommend TidyCal, about $30 one time and it takes deposits.", "score": 9, "url": "c1",
             "replies": {"items": [{"body": "Too expensive for me, I moved away from Acuity", "score": 4, "url": "c2"}]}},
            {"body": "Happy to show you how, I can also help you build one for $97 per month", "score": 1, "url": "c3"},
        ]}},
]}
LENS = {"pains": [{"name": "Price", "patterns": ["expensive", r"\$\d"]}],
        "features": [{"name": "Deposits", "patterns": ["deposit"]}],
        "alternatives": [{"name": "TidyCal", "patterns": ["tidycal"]}, {"name": "Acuity", "patterns": ["acuity"]}]}


class DemandSignalsTest(unittest.TestCase):
    def run_script(self, *args):
        out = subprocess.run([sys.executable, "-B", str(SCRIPT), *args], check=True, capture_output=True, text=True)
        return out.stdout

    def test_collect_and_report(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            (tmp / "run.json").write_text(json.dumps(RUN))
            (tmp / "lens.json").write_text(json.dumps(LENS))
            self.run_script("collect", str(tmp / "run.json"), "--topic", TOPIC, "--since", "2025-12-08",
                            "--until", "2026-12-08", "--x-since", "2026-11-08", "-o", str(tmp / "signals.json"))
            doc = json.loads((tmp / "signals.json").read_text())
            types = {r["url"]: r["type"] for r in doc["rows"]}
            report = self.run_script("report", str(tmp / "signals.json"), str(tmp / "lens.json"), "-o", str(tmp / "spec.json"))
            spec = json.loads((tmp / "spec.json").read_text())

        self.assertEqual(types[ASKS[0]["url"]], "Asking")
        self.assertEqual(types[ASKS[-1]["url"]], "Switching")
        self.assertEqual(types["https://www.reddit.com/r/SideProject/comments/l1/x/"], "Launch")
        # A roundup list, a passing "looking for", and a long funnel post are not asks; a repost of the same text counts once.
        self.assertEqual([types[f"https://x.com/a/status/{n}"] for n in (1, 3, 4)], ["Mention"] * 3)
        self.assertNotIn("https://x.com/a/status/2", types)
        self.assertNotIn("https://x.com/a/status/5", types)  # a repost
        # Replies are flattened, moderator notes dropped, and a reply never counts as an ask; sellers are Launch.
        self.assertEqual((types["c1"], types["c2"], types["c3"]), ("Mention", "Switching", "Launch"))
        self.assertNotIn("c0", types)
        self.assertEqual(doc["meta"]["dropped_off_topic"], 1)
        self.assertEqual(doc["meta"]["dropped_out_of_window"], 1)

        self.assertIn("VERDICT: Strong demand — asking/switching 10 across 10 communities, 2 in last 30 days", report)
        self.assertIn("launch threads/posts 1", report)
        self.assertIn("  - Price: 2 / 1 ", report)  # the seller's "$97 per month" pitch is not a buyer's pain
        self.assertIn("most mentioned: pain Price; feature Deposits; alternative tie / none", report)
        signals = {r[12]: r for r in spec["sheets"][2]["rows"]}
        self.assertEqual(signals["c1"][11], "$30")  # a buyer's reply keeps its price
        self.assertEqual(signals["c3"][11], "")  # a seller's pitch does not
        self.assertEqual(signals["https://www.reddit.com/r/SideProject/comments/l1/x/"][11], "")
        self.assertEqual([s["name"] for s in spec["sheets"]], ["Summary", "Themes", "Signals"])


if __name__ == "__main__":
    unittest.main()
