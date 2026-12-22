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
                first = next((line for line in body.splitlines() if "**Line 1" in line), "")
                self.assertIn("Waka Doc link", first)
                self.assertIn("filename", first)
                self.assertNotIn("workbook only if asked", body.lower())
                if slug == "amazon-category-report":
                    self.assertRegex(body, r"CSV paths.*`attachments`")
                else:
                    self.assertRegex(body, r"outputs/\S+\.xlsx.*`attachments`")
                    scope = body.split("## Core Rules")[0].lower()
                    for phrase in ("default", "publish_doc", "send_file", "chat only", "no doc", "no file"):
                        self.assertIn(phrase, scope)

    def test_no_publication_thresholds(self):
        # Sampling and scoring thresholds elsewhere in a skill are legitimate.
        gate = re.compile(
            r"\bonly (?:for|when delivering) \d+|when also publishing a written report"
            r"|(?:\d+\+|at least \d+|more than \d+) (?:rows|creators|leads|questions)\b"
        )
        for slug in RESEARCH_SKILLS:
            with self.subTest(skill=slug):
                source = (ROOT / "skills" / slug / "SKILL.md").read_text()
                for paragraph in source.lower().split("\n\n"):
                    if "publish_doc" in paragraph or "waka doc" in paragraph:
                        self.assertNotRegex(paragraph, gate, "Deliver the Doc even for small requests")

    def test_skill_creator_teaches_the_same_default(self):
        creator = (WEB / "agent/skills/skill-creator.ts").read_text()
        rule = next((line for line in creator.splitlines() if "publish_doc" in line), "")
        for term in ("research", "audit", "shortlist", "report", "structured Waka Doc",
                     "by default", "regardless of item count", "attachments", "send_file",
                     "workbooks", "explicitly excludes"):
            self.assertIn(term, rule)

    def test_bundled_instructions_match_sources(self):
        bundle = json.loads((WEB / "lib/generated/managed-skills.json").read_text())
        for slug in RESEARCH_SKILLS:
            with self.subTest(skill=slug):
                source = (ROOT / "skills" / slug / "SKILL.md").read_bytes()
                self.assertEqual(base64.b64decode(bundle[slug]["files"]["SKILL.md"]), source,
                                 "Regenerate with node apps/web/scripts/build-managed-skills.mjs")
