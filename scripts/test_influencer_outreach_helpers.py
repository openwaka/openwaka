"""Offline contracts for creator discovery, contact evidence and the spreadsheet handoff."""
import base64
import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SKILL = ROOT / "skills/influencer-outreach"
SCRIPT = SKILL / "scripts/creators.py"
spec = importlib.util.spec_from_file_location("creators", SCRIPT)
creators = importlib.util.module_from_spec(spec)
spec.loader.exec_module(creators)


class CreatorHelpers(unittest.TestCase):
    def test_age_in_days(self):
        cases = {
            0: ["today", "hoje", "hoy", "heute", "今天"],
            1: ["yesterday", "ontem", "ayer", "gestern", "昨天", "há 1 dia", "vor 1 Tag"],
            5 / 24: ["5 hours ago", "5h ago", "há 5 horas", "hace 5 horas", "vor 5 Stunden", "5小时前"],
            2: ["2 days ago", "Transmitido há 2 dias", "Estreou ha 2 dias"],
            3: ["3天前"],
            4: ["Streamed 4 days ago", "Premiered 4 days ago"],
            5: ["hace 5 días", "hace 5 dias"],
            7: ["2026-12-15", "2026-12-15T10:30:00Z", "2026-12-15T12:00:00+02:00"],
            9: ["9d ago"],
            13: ["há 13 dias", "ha 13 dias", "hace 13 días", "vor 13 Tagen", "13天前"],
            14: ["há 2 semanas", "hace 2 semanas", "vor 2 Wochen", "2周前"],
            21: ["3 weeks ago", "3w ago"],
            30: ["há 1 mês", "ha 1 mes"],
            60: ["2 months ago", "2mo ago", "hace 2 meses", "2个月前"],
            90: ["há 3 meses", "hace 3 meses", "vor 3 Monaten", "3个月前"],
            365: ["1 year ago", "1y ago", "há 1 ano", "hace 1 año", "hace 1 ano", "vor 1 Jahr", "1年前"],
        }
        for expected, values in cases.items():
            for text in values:
                with self.subTest(text=text):
                    self.assertAlmostEqual(creators.parse_published_age_days(text, date(2026, 12, 22)), expected)

    def test_unknown_age_stays_unknown(self):
        for value in (None, "", " ", "upcoming", "2026-02-30", "5 views", "soon", "3m ago", "13"):
            with self.subTest(value=value):
                self.assertIsNone(creators.parse_published_age_days(value))

    def test_platform_scoped_keys(self):
        keys = creators.canonical_creator_keys
        self.assertEqual(keys("YouTube", "UCAbC", "@Example/", "https://youtube.com/@EXAMPLE/?x"),
                         ["youtube:id:ucabc", "youtube:handle:example"])
        self.assertEqual(keys("youtube", None, None, "https://m.youtube.com/channel/UCAbC/videos?x=1"),
                         ["youtube:id:ucabc"])
        self.assertEqual(keys("youtube", None, None, "https://youtube.com/@%E8%8C%B6#top"), ["youtube:handle:茶"])
        self.assertEqual(keys("instagram", "", "", "https://instagram.com/Example/?a=b"), ["instagram:handle:example"])
        self.assertEqual(keys("tiktok", "", "", "https://www.tiktok.com/@Example/"), ["tiktok:handle:example"])


class CreatorPipeline(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def write(self, name, data):
        path = self.root / name
        path.write_text(json.dumps(data), encoding="utf-8")
        return path

    def parse(self, *args):
        output = self.root / "output.json"
        run = subprocess.run([sys.executable, SCRIPT, "parse", *args, "-o", output],
                             text=True, capture_output=True, check=True)
        self.assertLessEqual(len(run.stdout.encode()), 2000)
        result = json.loads(output.read_text(encoding="utf-8"))
        for key, value in result["summary"].items():
            self.assertIn(f"{key}={value}", run.stdout)
        return result, run.stdout

    def test_bridge_late_in_batch_combines_contacts_profiles_and_audit(self):
        email = self.write("email.json", {"calls": [
            {"tool": "post_waveinflu_email_lookup", "ok": True, "data": {"data": {
                "platform": "youtube", "profile_url": "https://www.youtube.com/channel/UCabc?ref=1",
                "email": {"status": "found", "source": "across_platform", "value": "contact@example.org"},
            }}},
            {"tool": "post_waveinflu_ai_search", "ok": False, "data": {"id": "UCfailed"}},
        ]})
        profile = self.write("profile.json", {"results": [
            {"tool": "influencersclub.creators-enrich-profile", "successful": True, "data": {"result": {
                "email": "other@example.org", "email_status": "valid",
                "youtube": {"custom_url": "@Example", "title": "Example", "subscriber_count": 18000,
                            "most_recent_post_date": "2026-12-01", "avg_views": 200},
            }}},
        ]})
        audit = self.write("videos.json", {"calls": [
            {"tool": "crawl4ai.youtube-channel-videos", "ok": True, "data": {
                "channel_url": "https://youtube.com/@example/videos", "videos": [
                    {"views": "1.2K views", "published_time": "3w ago"},
                    {"views": "2,000", "published_time": "há 13 dias"},
                    {"views": 1000, "published_time": "9d ago"},
                    {"published_time": "unavailable"},
                ],
            }},
        ]})
        discovery = self.write("search.json", {"calls": [
            {"tool": "post_waveinflu_ai_search", "ok": True, "data": {"data": {"items": [
                {"id": "UCabc", "username": "EXAMPLE", "region": "BR", "language": "pt",
                 "email": "unchecked@example.org", "faceVisibility": "clear_face", "averagePlayCount": 300},
            ]}}},
        ]})
        for paths in ((email, profile, audit, discovery), (discovery, audit, profile, email)):
            result, _ = self.parse(*paths, "--collected", "2026-12-20", "--reference-date", "2026-12-22")
            self.assertEqual(result["summary"], {"input": 4, "merged": 1, "skipped_seen": 0, "filtered_out": 0,
                                                 "kept": 1, "with_email": 1})
            row, = result["creators"]
            self.assertEqual(set(row["keys"]), {"youtube:id:ucabc", "youtube:handle:example"})
            self.assertEqual((row["email"], row["email_status"], row["email_source"]),
                             ("contact@example.org", "found", "across_platform"))
            self.assertEqual(row["email_verification"], "Found in creator database (across_platform, unverified)")
            self.assertNotIn("Verified", row["email_verification"])
            self.assertEqual((row["followers"], row["avg_views"], row["latest_post_age_days"]), (18000, 1400, 9))
            self.assertEqual((row["collected"], row["region"], row["face_visibility"]), ("2026-12-20", "BR", "clear_face"))

    def test_flat_video_records_use_channel_identity_and_ignore_missing_counts(self):
        path = self.write("videos.json", {"tool": "crawl4ai.youtube-channel-videos", "data": [
            {"channel": {"id": "UCsample", "handle": "@Example"}, "id": "video1", "views": 0,
             "publishedAt": "2026-12-16", "url": "https://youtube.com/watch?v=video1"},
            {"channel_id": "UCsample", "id": "video2", "views": 100, "published": "yesterday"},
            {"channel_url": "https://youtube.com/@Example", "video_id": "video3", "published": "unknown"},
        ]})
        result, _ = self.parse(path, "--reference-date", "2026-12-22")
        row, = result["creators"]
        self.assertEqual(row["profile_url"], "https://www.youtube.com/channel/UCsample")
        self.assertEqual((row["avg_views"], row["latest_post_age_days"]), (50, 1))
        self.assertEqual(set(row["keys"]), {"youtube:id:ucsample", "youtube:handle:example"})

    def test_state_remembers_aliases_and_keeps_exclusions_read_only(self):
        state = self.root / "drafts/seen.json"
        excludes = self.write("exclude.json", ["@Ignore", "UCold", "https://youtube.com/@prior", "youtube:id:ucfirst"])
        original = excludes.read_bytes()
        options = ["--platform", "youtube", "--state-file", state, "--exclude-file", excludes]
        first = self.write("first.json", [{"username": "@Example"}, {"username": "ignore"}, {"id": "UCold"},
                                          {"username": "Prior"}, {"id": "UCfirst"}])
        result, _ = self.parse(first, *options)
        self.assertEqual(result["summary"]["skipped_seen"], 4)
        self.assertEqual(result["summary"]["kept"], 1)
        second = self.write("second.json", {"data": {"items": [{"id": "UCbridge", "username": "EXAMPLE"}]}})
        result, _ = self.parse(second, *options)
        self.assertEqual(result["summary"]["skipped_seen"], 1)
        self.assertEqual(result["creators"], [])
        third = self.write("third.json", {"profile_url": "https://youtube.com/channel/UCbridge/"})
        result, _ = self.parse(third, *options)
        self.assertEqual(result["creators"], [])
        self.assertEqual(excludes.read_bytes(), original)
        self.assertEqual(set(json.loads(state.read_text())), {"youtube:handle:example", "youtube:id:ucbridge"})

    def test_filters_include_boundaries_and_reject_unknown_metrics(self):
        base = {"platform": "youtube", "followerCount": 100, "averagePlayCount": 200,
                "most_recent_post_date": "2026-12-15", "email": "unverified@example.org"}
        variants = [{}, {"followerCount": 200}, {"followerCount": 99}, {"followerCount": 201},
                    {"averagePlayCount": 199}, {"most_recent_post_date": "2mo ago"}, {"email": " "},
                    {"most_recent_post_date": "unknown"}, {"followerCount": None}, {"averagePlayCount": None},
                    {"platform": "instagram"}]
        source = self.write("filters.json", [{**base, **changes, "username": f"sample{i}"}
                                             for i, changes in enumerate(variants)])
        result, _ = self.parse(source, "--platform", "youtube", "--min-followers", "100", "--max-followers", "200",
                               "--min-avg-views", "200", "--max-age-days", "7", "--require-email",
                               "--reference-date", "2026-12-22")
        self.assertEqual(result["summary"]["filtered_out"], 9)
        self.assertEqual([row["handle"] for row in result["creators"]], ["sample0", "sample1"])
        self.assertEqual(result["creators"][0]["email_verification"], "Unverified")

    def test_filtered_candidate_can_return_after_enrichment_and_output_failure_preserves_state(self):
        state = self.write("seen.json", ["youtube:handle:past"])
        query = self.write("query.json", {"id": "UCabc", "username": "new"})
        contact = self.write("enriched.json", {"profile_url": "https://youtube.com/@new", "email": "new@example.org"})
        flags = ["--require-email", "--state-file", state]
        self.assertEqual(self.parse(query, *flags)[0]["creators"], [])
        before = state.read_bytes()
        with self.assertRaises(subprocess.CalledProcessError):
            self.parse(query, contact, *flags, "--xlsx-spec", self.root)
        self.assertEqual(state.read_bytes(), before)
        self.assertEqual(self.parse(query, contact, *flags)[0]["summary"]["kept"], 1)

    def test_platforms_and_contact_labels(self):
        source = self.write("profiles.json", {"results": [
            {"tool": "task_creators.search", "data": {"creators": [
                {"platform": "instagram", "username": "shared", "followers": 500},
                {"platform": "tiktok", "username": "shared", "followers": 100},
            ]}},
            {"tool": "influencersclub.creators-enrich-raw", "data": {"result": {
                "email": "valid@example.org", "email_status": "valid", "instagram": {"username": "@Shared"},
            }}},
            {"tool": "post_waveinflu_email_lookup", "data": {
                "profile_url": "https://tiktok.com/@shared", "email": {"status": "not_found", "value": None},
            }},
            {"tool": "post_waveinflu_email_lookup", "data": {
                "profile_url": "https://youtube.com/@shared",
                "email": {"status": "found", "value": "found@example.org", "source": "bio_email"},
            }},
        ]})
        result, _ = self.parse(source)
        self.assertEqual({row["platform"]: row["email_verification"] for row in result["creators"]}, {
            "instagram": "Verified in creator database (valid)", "tiktok": "Not public",
            "youtube": "Verified in creator database (bio_email)",
        })

    def test_missing_lookup_is_not_public(self):
        source = self.write("missing.json", {"calls": [
            {"tool": "post_waveinflu_email_lookup", "ok": True, "data": {
                "profile_url": f"https://youtube.com/@sample{i}",
                "email": {"status": status, "value": None, "source": None},
            }} for i, status in enumerate(("missing", "MiSSing", "NOT_FOUND"))
        ]})
        target = self.root / "spec.json"
        result, _ = self.parse(source, "--xlsx-spec", target)
        self.assertEqual([row["email_verification"] for row in result["creators"]], ["Not public"] * 3)
        shortlist, summary = json.loads(target.read_text())["sheets"]
        self.assertEqual([row[10:12] for row in shortlist["rows"]], [["", "Not public"]] * 3)
        self.assertEqual(dict(summary["rows"])["Not public"]["formula"], '=COUNTIF(Shortlist!L2:L4,"Not public")')

    def test_cross_platform_source_stays_unverified_even_with_a_valid_status(self):
        source = self.write("profile.json", {"platform": "instagram", "username": "sample",
                                             "email": "sample@example.org", "email_status": "valid",
                                             "email_source": "across_platform"})
        result, _ = self.parse(source)
        self.assertEqual(result["creators"][0]["email_verification"],
                         "Found in creator database (across_platform, unverified)")

    def test_digest_limits_do_not_truncate_saved_results(self):
        source = self.write("long.json", [{"username": "长" * 80 + str(i)} for i in range(55)])
        for flags in ([], ["--limit", "1"]):
            result, digest = self.parse(source, "--platform", "youtube", *flags)
            self.assertEqual(len(result["creators"]), 55)
            self.assertLessEqual(len(digest.splitlines()), 2 if flags else 31)

    def test_workbook_preserves_text_and_only_summary_formulas(self):
        values = ["=1+1", "+12", "-34", "@example"]
        contacts = [
            {"email": "checked@example.org", "email_status": "valid"},
            {"email": "unchecked@example.org"},
            {"email": {"status": "found", "value": "other@example.org", "source": "across_platform"}},
            {"email": {"status": "found", "value": "bio@example.org", "source": "bio_email"}},
        ]
        source = self.write("sheet.json", [{"platform": "youtube", "username": f"item{i}", "fullName": name,
                                            **contacts[i], "region": {"formula": "=1+2"}} for i, name in enumerate(values)])
        target, book = self.root / "spec.json", self.root / "book.xlsx"
        self.parse(source, "--xlsx-spec", target)
        shortlist, summary = json.loads(target.read_text())["sheets"]
        self.assertEqual([shortlist["name"], summary["name"]], ["Shortlist", "Summary"])
        self.assertFalse(any(isinstance(value, dict) for row in shortlist["rows"] for value in row))
        self.assertEqual(summary["rows"][0][1], {"formula": "=COUNTA(Shortlist!A2:A5)"})
        cross = "Found in creator database (across_platform, unverified)"
        self.assertEqual(shortlist["rows"][2][10:12], ["other@example.org", cross])
        counts = dict(summary["rows"])
        self.assertEqual(counts[cross]["formula"], f'=COUNTIF(Shortlist!L2:L5,"{cross}")')
        verified = counts["Verified emails"]["formula"]
        self.assertNotIn("across_platform", verified)
        self.assertEqual(verified, "=" + "+".join(
            f'COUNTIFS(Shortlist!K2:K5,"<>",Shortlist!L2:L5,"{label}")' for label in (
                "Verified in creator database (bio_email)", "Verified in creator database (valid)",
                "Independently verified on external site",
            )
        ))
        if importlib.util.find_spec("openpyxl") is None:
            self.skipTest("Install the workbook builder's openpyxl dependency to check the exported cells")
        from openpyxl import load_workbook

        subprocess.run([sys.executable, SKILL / "references/build_xlsx.py", target, book], check=True)
        workbook = load_workbook(book)
        self.assertEqual(workbook.sheetnames, ["Shortlist", "Summary"])
        sheet = workbook["Shortlist"]
        self.assertEqual([cell.value for cell in sheet["C"][1:]], values)
        self.assertTrue(all(cell.data_type == "s" for cell in sheet["C"][1:]))
        self.assertFalse(any(cell.data_type == "f" for row in sheet for cell in row))
        self.assertEqual(sheet["K2"].value, "checked@example.org")
        self.assertIsNone(sheet["K3"].value)
        self.assertEqual(sheet["K4"].value, "other@example.org")
        self.assertEqual(sheet["L4"].value, cross)
        formulas = dict(workbook["Summary"].values)
        self.assertEqual(formulas["Verified emails"], verified)
        self.assertEqual(formulas[cross], counts[cross]["formula"])
        self.assertTrue(all(cell.data_type == "f" for cell in workbook["Summary"]["B"][1:]))


class SkillContract(unittest.TestCase):
    def test_discovery_and_batching(self):
        skill = (SKILL / "SKILL.md").read_text(encoding="utf-8")
        description = next(line for line in skill.splitlines() if line.startswith("description:"))
        for trigger in ("influencers", "KOLs", "creators", "YouTubers", "TikTok Shop affiliates",
                        "达人", "博主", "网红", "创作者", "influenciadores", "creadores", "Content-Ersteller"):
            self.assertIn(trigger, description)
        for name in ("post_waveinflu_ai_search", "post_waveinflu_email_lookup",
                     "influencersclub.creators-enrich-profile", "scripts/creators.py", "--state-file"):
            self.assertIn(name, skill)
            self.assertIn(name, (SKILL / "references/aisa-tools.md").read_text())
        self.assertRegex(skill, r"Never fan out parallel subagents .*ad-hoc parsing scripts")
        self.assertIn("<= 20 calls per batch", skill)
        self.assertIn("Found in creator database (across_platform, unverified)", skill)
        discovery = skill.split("### Step 2", 1)[1].split("### Step 3", 1)[0]
        self.assertIn("**YouTube, or regional TikTok / Instagram**", discovery)
        self.assertIn('set `platform` to match the brief (`"youtube"`, `"tiktok"`, or `"instagram"`)', discovery)

    def test_existing_conversation_task_switch(self):
        instructions = (ROOT / "apps/web/agent/instructions.md").read_text()
        self.assertIn("load it with eve__skill before starting the work. Even when switching to a new task "
                      "inside an existing conversation, check for a matching skill and load it first", instructions)

    def test_managed_package_matches_sources(self):
        bundle = ROOT / "apps/web/lib/generated/managed-skills.json"
        package = json.loads(bundle.read_text())["influencer-outreach"]
        self.assertIn("scripts/creators.py", package["executable"])
        for path in ("SKILL.md", "references/aisa-tools.md", "references/practice-tips.md", "scripts/creators.py"):
            self.assertEqual(base64.b64decode(package["files"][path]), (SKILL / path).read_bytes(),
                             "Regenerate with node apps/web/scripts/build-managed-skills.mjs")


if __name__ == "__main__":
    unittest.main()
