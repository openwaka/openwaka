"""Check the research gallery's delivery contract in source and in the runtime bundle."""
import base64
import json
import re
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "apps/web"
RESEARCH_SKILLS = (
    "account-tracker",
    "ad-library-spy",
    "ai-visibility-check",
    "amazon-category-report",
    "b2b-lead-finder",
    "cn-content-research",
    "competitor-site-intel",
    "demand-signal-finder",
    "influencer-outreach",
    "keyword-niche-research",
    "social-trend-radar",
    "voice-of-customer-miner",
)


class ResearchSkillDeliverables(unittest.TestCase):
    def assert_doc_delivery(self, text):
        rule = text.replace("`", "").lower()
        for phrase in ("by default", "setall doc", "publish_doc()", "attachments",
                       "do not also call send_file() in chat", "use send_file() only for",
                       "no doc", "file only", "explicit request for the file in chat",
                       "publish_doc() fails, is unavailable, or returns"):
            self.assertIn(phrase, rule)
        self.assertIn("returns requesterCannotOpenTeamDoc: true", text.replace("`", ""))

    def assert_no_duplicate_send(self, text):
        # Check other branches and supporting instructions even when the default is correct.
        plain = " ".join(text.lower().replace("`", "").replace("*", "").split())
        for stale in ("always call send_file", "send both", "both the excel tracker (send_file)",
                      "and workbook in chat", "workbook only if asked"):
            self.assertNotIn(stale, plain)
        remaining = plain.replace("do not also call send_file()", "").replace("use send_file() only for", "")
        self.assertNotIn("send_file", remaining, "Keep chat sends within the explicit delivery exceptions")

    def test_research_skills_match_starter_codes(self):
        catalog = (WEB / "lib/analytics/catalog/access.ts").read_text()
        codes = re.search(r"\bstarterCodes\s*=\s*(\[.*?\])\s*as const", catalog, re.S)
        self.assertIsNotNone(codes, "Cannot find starterCodes in the access catalog")
        self.assertCountEqual(RESEARCH_SKILLS, json.loads(codes[1]))

    def test_doc_and_downloadable_data(self):
        for slug in RESEARCH_SKILLS:
            with self.subTest(skill=slug):
                source = (ROOT / "skills" / slug / "SKILL.md").read_text()
                _, manifest, body = source.split("---\n", 2)
                tools = re.search(r"^allowed-tools: (.+)$", manifest, re.M)
                self.assertIsNotNone(tools, "Declare both delivery tools in allowed-tools")
                for tool in ("publish_doc", "send_file"):
                    self.assertIn(tool, tools[1].split())
                    self.assertRegex(body, rf"\b{tool}\(")
                scope = body.split("## Budget & Scope", 1)[1].split("\n## ", 1)[0]
                self.assert_doc_delivery(scope)
                for phrase in ("on disk", "regardless of item count", "chat only", "no file", "skip the doc"):
                    self.assertIn(phrase, scope.lower())
                delivery = re.search(r"^#{2,3} [^\n]*[Dd]eliver[^\n]*\n(.*?)(?=\n##)", body, re.M | re.S)
                self.assertIsNotNone(delivery)
                step = delivery[1]
                self.assert_doc_delivery(step)
                reply = body.split("## Chat Reply Format", 1)[1]
                first = next((line for line in reply.splitlines() if "**Line 1" in line), "")
                for phrase in ("Setall Doc link", "[Title](url)", "filename", "download", "attached in the Doc"):
                    self.assertIn(phrase, first)
                if slug == "amazon-category-report":
                    self.assertRegex(step, r"CSVs.*`attachments`")
                    self.assertIn("CSVs", first)
                else:
                    self.assertRegex(step, r"outputs/\S+\.xlsx.*`attachments`")
                    self.assertIn(".xlsx", first)
                if slug == "b2b-lead-finder":
                    self.assertRegex(body, r"outputs/decision-makers\.xlsx` in `attachments`")
                self.assert_no_duplicate_send(body)
                for reference in (ROOT / "skills" / slug / "references").glob("*.md"):
                    self.assert_no_duplicate_send(reference.read_text())
                for line in body.splitlines():
                    if "say so in one line" in line:
                        self.assertIn("skip the Doc and workbook", line)

    def test_no_publication_thresholds(self):
        # Sampling and scoring thresholds elsewhere in a skill are legitimate.
        gate = re.compile(
            r"\bonly (?:for|when delivering) \d+|when also publishing a written report"
            r"|(?:\d+\+|at least \d+|more than \d+) (?:rows|creators|leads|questions|items|results|products|posts)\b"
        )
        for slug in RESEARCH_SKILLS:
            with self.subTest(skill=slug):
                source = (ROOT / "skills" / slug / "SKILL.md").read_text()
                for paragraph in source.lower().split("\n\n"):
                    if "publish_doc" in paragraph or "setall doc" in paragraph:
                        self.assertNotRegex(paragraph, gate, "Deliver the Doc even for small requests")

    def test_skill_creator_teaches_the_same_default(self):
        creator = (WEB / "agent/skills/skill-creator.ts").read_text()
        rule = next((line for line in creator.splitlines() if "publish_doc" in line), "")
        self.assert_doc_delivery(rule)
        self.assert_no_duplicate_send(rule)
        for term in ("research", "audit", "shortlist", "report", "structured setall doc",
                     "regardless of item count", ".xlsx", ".csv", "chat only", "no file", "skip the doc"):
            self.assertIn(term, rule.lower())

    def test_bundled_instructions_match_sources(self):
        bundle = json.loads((WEB / "lib/generated/managed-skills.json").read_text())
        for slug in RESEARCH_SKILLS:
            with self.subTest(skill=slug):
                source = (ROOT / "skills" / slug / "SKILL.md").read_bytes()
                bundled = base64.b64decode(bundle[slug]["files"]["SKILL.md"])
                self.assertIn(b"requesterCannotOpenTeamDoc: true", bundled)
                self.assertEqual(bundled, source,
                                 "Regenerate with node apps/web/scripts/build-managed-skills.mjs")
