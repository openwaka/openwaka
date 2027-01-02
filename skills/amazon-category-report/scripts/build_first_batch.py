#!/usr/bin/env python3
"""Deterministic first-batch Amazon market report builder (merchant-first, Setall Docs safe).

Supports two explicit evidence input modes:
1. Primary blank-input Setall AIsa MCP mode (`--run-dir <dir>`): reads
   `run-manifest.json` + `raw/*.json` created by `scripts/collect_stage.py`,
   validates SHA256 integrity and keyword alignment, and refuses stale or
   cross-keyword substitution.
2. Explicit archive replay mode (`--evidence-dir <dir> --allow-legacy-evidence`):
   reads legacy compound JSON files only when archive replay is explicitly
   requested.

Outputs (all CSVs written with UTF-8 BOM for Windows Excel compatibility):
- `top100-candidates-47col.csv` (47 columns, `Prime价 <= 0` sentinels cleaned to blank)
- `candidate-audit.csv` (1 row per primary candidate with disposition & anomaly flags)
- `supplemental-candidates.csv` (external supplemental queries, excluded from frozen stats)
- `first-batch-metrics.json` (structured metrics, anomalies, sensitivity, benchmarks)
- `tables-and-charts.md` (standalone Markdown distribution tables)
- `product-cards.md` (standalone track representative cards without redundant URL dumps)
- `first-batch-report.md` (merchant-first Setall Docs Markdown report, zero raw HTML)

Zero external dependencies (Python 3 standard library only) and zero network calls.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import html
import json
import math
import re
from collections import Counter, defaultdict
from datetime import date, timedelta
from pathlib import Path
from typing import Any

from report_locale import (LANGUAGES, ReportText, display, export_descriptions, join_messages,
                           message, report_format, report_language, tr)

# Exact 47-column Jiupai TOP100 export header order.
COLUMNS_47: list[str] = [
    "销量排名",
    "主图",
    "ASIN",
    "父ASIN",
    "品牌",
    "标题",
    "当前售价",
    "Prime价",
    "毛利率",
    "FBA配送费",
    "月销量(精灵估算)",
    "月销量增速",
    "近30天月销售额",
    "大类BSR",
    "BSR增速",
    "星级",
    "评论数",
    "留评率",
    "Listing质量分",
    "上架时间",
    "配送方式",
    "BS节点",
    "类目路径",
    "类目ID",
    "卖家数",
    "Buy Box卖家",
    "变体数",
    "包装重量",
    "重量单位",
    "包装尺寸",
    "尺寸类型",
    "Badge标识",
    "Best Seller",
    "Amazon's Choice",
    "A+页面",
    "视频",
    "商品链接",
    "averagePrice",
    "dataSnapshotMonth",
    "dimension",
    "keyword",
    "nodeIdPath",
    "sellerId",
    "sellerNation",
    "sku",
    "sourceTool",
    "weight",
]

MARKETPLACE_LABELS_ZH: dict[str, str] = {
    "US": message("market_us"),
    "UK": message("market_uk"),
    "DE": message("market_de"),
    "FR": message("market_fr"),
    "JP": message("market_jp"),
    "CA": message("market_ca"),
    "IT": message("market_it"),
    "ES": message("market_es"),
}

# Nine verified Jiupai vertical tracks (for travel vacuum bags profile) plus explicit unknown bucket.
TRACK_ORDER: list[tuple[str, str, str, str]] = [
    ("cordless_rechargeable_pump_kit", message("cordless_rechargeable_pump_kits"), message("cordless_pump"), message("the_title_or_sku_specifies_cordless_rechargeable_or")),
    ("usb_wired_pump_kit", message("wired_usb_pump_kits"), message("wired_pump"), message("the_title_or_sku_specifies_a_corded_pump")),
    ("digital_high_pressure_pump", message("digital_or_high_pressure_pumps"), message("high_pressure_smart_pump"), message("the_listing_specifies_high_pressure_35_kpa_60")),
    ("hand_pump_kit", message("hand_pump_kits"), message("hand_pump_kits"), message("the_title_or_sku_specifies_a_hand_pump")),
    ("pump_free_roll_up", message("pump_free_roll_up_bags"), message("roll_up_without_pump"), message("the_title_or_sku_specifies_roll_up_compression")),
    ("home_travel_generic_valve", message("general_purpose_vacuum_bags_for_home_and_travel"), message("home_and_travel"), message("the_listing_specifies_a_universal_valve_or_a")),
    ("premium_integrated_system", message("premium_integrated_compression_systems"), message("integrated_system"), message("the_listing_specifies_a_built_in_pump_or")),
    ("hanging_garment", message("hanging_garment_bags"), message("hanging_storage"), message("the_title_or_sku_specifies_hanging_vacuum_storage")),
    ("dirty_clothes_separation", message("compression_bags_for_separate_laundry"), message("laundry_separation"), message("laundry_separation_is_the_main_function_a_bonus")),
    ("unknown", message("unclassified"), message("pending_classification"), message("the_listing_gives_too_little_detail_about_the")),
]
TRACK_NAME_BY_ID = {tid: name for tid, name, _, _ in TRACK_ORDER}
TRACK_SHORT_BY_ID = {tid: short for tid, _, short, _ in TRACK_ORDER}
TRACK_ID_BY_NAME = {name: tid for tid, name, _, _ in TRACK_ORDER}

# Generic price-tier tracks when running on a non-vacuum-bag category without a custom profile.
GENERIC_TRACK_ORDER: list[tuple[str, str, str, str]] = [
    ("entry_value", message("entry_level_under_15"), message("entry_level_15"), message("value_products_priced_below_15")),
    ("mainstream_mid", message("midrange_15_35"), message("midrange_15_35_2"), message("core_midrange_products_priced_from_15_to_under")),
    ("mid_high_upgrade", message("upgraded_models_35_75"), message("upgraded_35_75"), message("products_in_the_35_75_range_positioned_around")),
    ("premium_flagship", message("premium_75"), message("premium_75_2"), message("flagship_or_premium_products_priced_at_75_or")),
    ("unknown", message("unclassified"), message("pending_classification"), message("price_unavailable_or_insufficient_information_to_classify")),
]

PRICE_BINS: list[tuple[str, str]] = [
    (message("price_under_15"), "(0, 15)"),
    (message("price_15_25"), "[15, 25)"),
    (message("price_25_35"), "[25, 35)"),
    (message("price_35_50"), "[35, 50)"),
    (message("price_50_75"), "[50, 75)"),
    (message("75_100_additional_band"), "[75, 100)"),
    (message("price_100_plus"), "[100, +∞)"),
    (message("unknown"), message("missing_or_0")),
]

STAR_BINS: list[tuple[str, str]] = [
    (message("rating_band_3_9"), message("rating_interval_0_3_9")),
    (message("rating_band_4_0_4_1"), message("rating_interval_3_9_4_1")),
    (message("rating_band_4_2_4_4"), message("rating_interval_4_1_4_4")),
    (message("rating_band_4_5_4_7"), message("rating_interval_4_4_4_7")),
    (message("rating_band_4_8_5_0"), message("rating_interval_4_7_5_0")),
    (message("unknown"), message("missing_or_outside_0_5_0")),
]

REVIEW_BINS: list[tuple[str, str]] = [
    ("<100", "[0, 100)"),
    ("100-499", "[100, 499]"),
    ("500-999", "[500, 999]"),
    ("1000-4999", "[1000, 4999]"),
    ("5000-9999", "[5000, 9999]"),
    (">=10000", "[10000, +∞)"),
    (message("unknown"), message("missing_or_0_2")),
]

PACK_SIZE_BINS: list[tuple[str, str]] = [
    (message("up_to_6_pieces"), "[1, 6]"),
    (message("7_12_pieces"), "[7, 12]"),
    (message("13_18_pieces"), "[13, 18]"),
    (message("19_or_more_pieces"), "[19, +∞)"),
    (message("unknown"), message("pack_size_missing_from_title_and_sku")),
]

DISPOSITION_LABELS_ZH: dict[str, str] = {
    "admitted_top100": message("included_in_the_main_sample_one_observation_per"),
    "eligible_beyond_top100": message("eligible_parent_outside_the_top_100"),
    "excluded_pump_only": message("excluded_pump_only_no_bags"),
    "excluded_food_sealer": message("excluded_food_vacuum_sealer_outside_the_category"),
    "excluded_unresolved_parent": message("excluded_parent_asin_could_not_be_verified"),
    "excluded_duplicate_parent_conflict": message("excluded_conflicting_records_for_one_parent_neither_the"),
}


def detect_category_profile(keyword: str, explicit_profile: str = "auto") -> str:
    if explicit_profile in ("travel_vacuum_bags", "generic"):
        return explicit_profile
    kl = (keyword or "").lower()
    if ("vacuum" in kl or "compression" in kl) and ("bag" in kl or "bags" in kl or "space saver" in kl):
        return "travel_vacuum_bags"
    return "generic"


def clean_text(value: Any) -> str:
    if isinstance(value, ReportText):
        return value
    if value is None:
        return ""
    return re.sub(r"\s+", " ", html.unescape(str(value))).strip()


def to_float(value: Any) -> float | None:
    if value is None or value == "" or isinstance(value, bool):
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    if math.isnan(num) or math.isinf(num):
        return None
    return num


def to_int(value: Any) -> int | None:
    num = to_float(value)
    if num is None:
        return None
    return int(round(num))


def clean_positive_price(value: Any) -> float | str:
    """Clean price fields: drop missing or sentinel values such as `-1` / `0`."""
    num = to_float(value)
    if num is None or num <= 0:
        return ""
    return num


def clean_non_negative_number(value: Any) -> float | int | str:
    num = to_float(value)
    if num is None or num < 0:
        return ""
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    return num


def parse_package_weight(raw: Any) -> tuple[str, str]:
    """Parse numeric value and unit strictly from packageWeight alone.

    Never borrows units from the separate item `weight` field.
    """
    text = clean_text(raw)
    if not text:
        return "", ""
    m = re.match(r"^([0-9]+(?:\.[0-9]+)?)\s*(.+)?$", text)
    if not m:
        return "", ""
    num_str = m.group(1)
    unit_str = (m.group(2) or "").strip()
    return num_str, unit_str


def parse_pack_size(title: Any, sku: Any = "") -> int | None:
    """Extract single-package piece/bag count from title or SKU text."""
    combined = f"{clean_text(sku)} | {clean_text(title)}".lower()
    # Match explicit pack/combo/pcs counts, ignoring dimensions (inches/cm/L/kPa/mAh) and years (2025/2026)
    patterns = (
        r"\b(\d{1,3})\s*(?:-|\s)?(?:pack|packs|pcs|pc|combo|piece|pieces|pk|bags|count)\b",
        r"\b(\d{1,3})\s*\+\s*(\d{1,3})\s*(?:pack|pcs|bags|combo)\b",
    )
    m_plus = re.search(patterns[1], combined)
    if m_plus:
        val = int(m_plus.group(1)) + int(m_plus.group(2))
        if 1 <= val <= 200:
            return val
    matches = [int(m.group(1)) for m in re.finditer(patterns[0], combined)]
    valid = [n for n in matches if 1 <= n <= 200]
    if valid:
        return valid[0]
    return None


def classify_pack_size_bin(pack_size: int | None) -> str:
    if pack_size is None or pack_size <= 0:
        return message("unknown")
    if pack_size <= 6:
        return message("up_to_6_pieces")
    if pack_size <= 12:
        return message("7_12_pieces")
    if pack_size <= 18:
        return message("13_18_pieces")
    return message("19_or_more_pieces")


def format_badge_summary(badge: Any) -> str:
    if isinstance(badge, dict):
        parts: list[str] = []
        for key in ("bestSeller", "amazonChoice", "newRelease", "ebc", "video"):
            val = badge.get(key)
            if val is None:
                continue
            sval = clean_text(val)
            if not sval or sval.upper() == "N":
                continue
            if sval.upper() == "Y":
                parts.append(message(f"badge_{key}"))
            else:
                parts.append(sval)
        return join_messages("; ", parts)
    return clean_text(badge)


def classify_price_bin(price: Any) -> str:
    val = to_float(price)
    if val is None or val <= 0:
        return message("unknown")
    if val < 15.0:
        return message("price_under_15")
    if val < 25.0:
        return message("price_15_25")
    if val < 35.0:
        return message("price_25_35")
    if val < 50.0:
        return message("price_35_50")
    if val < 75.0:
        return message("price_50_75")
    if val < 100.0:
        return message("75_100_additional_band")
    return message("price_100_plus")


def classify_star_bin(rating: Any) -> str:
    val = to_float(rating)
    if val is None or val <= 0 or val > 5.0:
        return message("unknown")
    if val <= 3.9:
        return message("rating_band_3_9")
    if val <= 4.1:
        return message("rating_band_4_0_4_1")
    if val <= 4.4:
        return message("rating_band_4_2_4_4")
    if val <= 4.7:
        return message("rating_band_4_5_4_7")
    return message("rating_band_4_8_5_0")


def classify_review_bin(ratings: Any) -> str:
    val = to_int(ratings)
    if val is None or val < 0:
        return message("unknown")
    if val < 100:
        return "<100"
    if val <= 499:
        return "100-499"
    if val <= 999:
        return "500-999"
    if val <= 4999:
        return "1000-4999"
    if val <= 9999:
        return "5000-9999"
    return ">=10000"


def classify_category_exclusion(
    product: dict[str, Any],
    *,
    profile: str = "travel_vacuum_bags",
) -> tuple[str | None, str]:
    """Return (exclusion_code, reason_zh) if product is out-of-category."""
    if profile != "travel_vacuum_bags":
        return None, ""

    title = clean_text(product.get("title"))
    tl = title.lower()
    node_path = clean_text(product.get("nodeLabelPath"))
    node_leaf = node_path.split(":")[-1].strip() if node_path else ""

    # 1. Food / kitchen vacuum sealers
    if (
        node_leaf == "Vacuum Sealers"
        or "vacuum sealer for food" in tl
        or "vacuum food sealer" in tl
        or "seal food" in tl
        or (
            "handheld vacuum sealer" in tl
            and "reusable bags" in tl
            and "clothing" not in tl
            and "clothes" not in tl
        )
    ):
        return "excluded_food_sealer", message("title_or_category_identifies_a_food_vacuum_sealer", node_leaf or message("unknown"))

    # 2. Standalone vacuum pumps (no storage bags included)
    explicit_no_bags = (
        "storage bags not included",
        "bags not included",
        "without storage bags",
        "(no bag)",
        "(pump only)",
        "pump only",
    )
    if any(kw in tl for kw in explicit_no_bags):
        return "excluded_pump_only", message("the_title_specifies_a_pump_sold_without_compression")
    if node_leaf in ("Pumps", "Portable Air Compressors"):
        return "excluded_pump_only", message("listed_under_pumps_outside_the_bag_kit_category", node_leaf)

    has_bag_pack_qty = bool(
        re.search(r"\b\d+\s*(?:-|\s)?(?:pack|packs|pcs|pc|combo|piece|count)\b", tl)
    )
    if re.search(
        r"^(?:[\d.]+\s*kpa\s+|cordless\s+|portable\s+|mini\s+|electric\s+|travel\s+|\w+\s+){0,5}vacuum\s+(?:bag\s+)?pump\s+for\s+",
        tl,
    ):
        return "excluded_pump_only", message("the_main_item_is_a_portable_or_electric")
    if re.search(r"vacuum\s+pump\s+for\s+(?:vacuum\s+)?storage\s+bags", tl) and not has_bag_pack_qty:
        return "excluded_pump_only", message("the_title_describes_a_standalone_vacuum_pump_without")
    if "travel air pump" in tl and not has_bag_pack_qty:
        return "excluded_pump_only", message("the_title_describes_a_travel_pump_and_gives")
    if re.search(r"pump,\s*travel\s*&?\s*home\s+air\s+pump\s+for\s+vacuum\s+storage\s+bags", tl):
        return "excluded_pump_only", message("the_title_identifies_a_standalone_pump_for_home")
    if "travel vacuum bags pump" in tl and not has_bag_pack_qty:
        return "excluded_pump_only", message("the_title_identifies_a_standalone_travel_vacuum_pump")

    return None, ""


def classify_track(
    product: dict[str, Any],
    detail_record: dict[str, Any] | None = None,
    *,
    profile: str = "travel_vacuum_bags",
) -> dict[str, Any]:
    """Evidence-prioritized vertical track classifier with optional detail verification.

    Detail `aboutItemFivePoint` evidence is used strictly for track classification
    (never to overwrite frozen ranking snapshot price, title, or metrics), and
    preserves exact raw bullet evidence plus any snapshot-vs-detail spec conflict.
    """
    if profile != "travel_vacuum_bags":
        p = to_float(product.get("price"))
        generic_names = {tid: name for tid, name, _, _ in GENERIC_TRACK_ORDER}
        if p is None or p <= 0:
            tid, reason = "unknown", message("no_valid_selling_price")
        elif p < 15.0:
            tid, reason = "entry_value", message("the_recorded_price_of_falls_in_the_entry", p)
        elif p < 35.0:
            tid, reason = "mainstream_mid", message("the_recorded_price_of_falls_in_the_midrange", p)
        elif p < 75.0:
            tid, reason = "mid_high_upgrade", message("the_recorded_price_of_falls_in_the_upgraded", p)
        else:
            tid, reason = "premium_flagship", message("the_recorded_price_of_falls_in_the_premium", p)
        return {
            "track_id": tid,
            "track_name": generic_names[tid],
            "track_evidence": reason,
            "track_classification_source": "price_tier_generic",
            "track_title_only": tid,
            "detail_evidence_snippet": "",
            "detail_request_id": "",
            "detail_spec_conflict": "",
        }

    title = clean_text(product.get("title"))
    sku = clean_text(product.get("sku"))
    text = f"{title} | {sku}" if sku else title
    tl = text.lower()

    def _title_only() -> tuple[str, str, str]:
        # Priority 1: Hanging garment storage
        if re.search(
            r"\bhanging\s+vacuum\b|\bcoat\s+storage\s+bag\s+hanging\b|\bhang(?:ing)?\s+(?:garment|coat|suit)\b",
            tl,
        ):
            return "hanging_garment", TRACK_NAME_BY_ID["hanging_garment"], message("the_title_specifies_hanging_vacuum_storage_for_clothing")

        # Priority 2: Dirty clothing separation (primary product, NOT bonus accessory or brand name)
        if re.search(
            r"\bdirty\s+clothes\b|\bdirty\s+clothing\b|\bdirty\s+laundry\b|\bwet\s+dry\s+bag\b",
            tl,
        ) and not re.search(r"includes\s+laundry\s+bag", tl):
            return (
                "dirty_clothes_separation",
                TRACK_NAME_BY_ID["dirty_clothes_separation"],
                message("the_title_identifies_a_travel_bag_for_separating"),
            )

        # Priority 3: High-pressure / digital / LED smart pump
        # Note: 6000Pa (= 6kPa) is standard mini-pump suction, not high-pressure (-60000Pa / 35-70kPa).
        if re.search(
            r"-?\b(?:35|60|70)\s*kpa\b|-?\b60000\s*pa\b|\bhigh[\s-]*pressure\b|\bled\s+pump\b|\blcd\b|\bdigital\s+display\b|\bsmart\s+pump\b",
            tl,
        ):
            return (
                "digital_high_pressure_pump",
                TRACK_NAME_BY_ID["digital_high_pressure_pump"],
                message("the_title_specifies_high_pressure_35_kpa_60"),
            )

        # Priority 4: Premium integrated compression system (explicit structural evidence only).
        has_builtin = bool(re.search(r"\bbuilt[\s-]*in\s+pump\b|\bintegrated\s+pump\b", tl))
        has_cube_structure = bool(
            re.search(r"\b(?:compression\s+|vacuum\s+seal\s+)?packing\s+cubes?\b|\bcompression\s+cubes?\b|\bvacuum\s+packing\s+set\b", tl)
        )
        has_pump_or_kit = bool(
            re.search(r"\bpump\b|\bw/pump\b|\bvacuum\s+kit\b|\bvacuum\s+packing\s+set\b", tl)
        )
        pack_nums = [
            int(m.group(1))
            for m in re.finditer(r"\b(\d+)\s*(?:-|\s)?(?:pack|packs|pcs|pc|combo|piece|set)\b", tl)
        ]
        is_bulk_bag_set = any(n >= 8 for n in pack_nums)
        if has_builtin:
            return (
                "premium_integrated_system",
                TRACK_NAME_BY_ID["premium_integrated_system"],
                message("the_title_identifies_a_travel_compression_bag_with"),
            )
        if has_cube_structure and has_pump_or_kit and not is_bulk_bag_set:
            return (
                "premium_integrated_system",
                TRACK_NAME_BY_ID["premium_integrated_system"],
                message("the_title_or_sku_identifies_a_compression_cube"),
            )

        # Priority 5: Pump-free roll-up compression bags
        if re.search(
            r"\bno\s+pump\b|\bpump[\s-]*free\b|\bno\s+vacuum(?:\s+or\s+pump)?\s+needed\b|\bno\s+vacuum\s+or\s+pump\b|\bno\s+vacuum\s+sacks\b|\bno\s+pumping\s+required\b|\bno\s+need\s+for\s+vacuum\b",
            tl,
        ):
            return (
                "pump_free_roll_up",
                TRACK_NAME_BY_ID["pump_free_roll_up"],
                message("the_title_specifies_use_without_a_pump_or"),
            )
        if re.search(r"\broll[\s-]*up\b", tl) and not re.search(
            r"\b(?:electric|cordless|wireless|rechargeable|hand)\s+pump\b|\bwith\s+pump\b", tl
        ):
            return (
                "pump_free_roll_up",
                TRACK_NAME_BY_ID["pump_free_roll_up"],
                message("the_title_specifies_roll_up_compression_without_a"),
            )

        # Priority 6: Hand pump kit
        if re.search(r"\bhand\s+pump\b|\bmanual\s+pump\b", tl):
            return (
                "hand_pump_kit",
                TRACK_NAME_BY_ID["hand_pump_kit"],
                message("the_title_or_sku_explicitly_includes_a_hand"),
            )

        # Priority 7: USB / cord-powered wired electric pump (explicitly cord-powered only)
        if re.search(
            r"\bplug[\s-]*in\b|\bwired\s+(?:electric\s+)?pump\b|\bcorded\s+(?:electric\s+)?pump\b",
            tl,
        ) and not re.search(r"\bcordless\b|\bwireless\b|\brechargeable\b", tl):
            return (
                "usb_wired_pump_kit",
                TRACK_NAME_BY_ID["usb_wired_pump_kit"],
                message("the_title_or_sku_specifies_a_plug_in"),
            )

        # Priority 8: Cordless rechargeable electric pump kit
        if re.search(r"\bcordless\b|\bwireless\b|\brechargeable\b|\b1500mah\b|\bbattery\b", tl):
            return (
                "cordless_rechargeable_pump_kit",
                TRACK_NAME_BY_ID["cordless_rechargeable_pump_kit"],
                message("the_title_or_sku_specifies_a_cordless_or"),
            )

        # Priority 9: Generic valve home & travel bags
        if re.search(r"\bpump\s+not\s+included\b", tl):
            return (
                "home_travel_generic_valve",
                TRACK_NAME_BY_ID["home_travel_generic_valve"],
                message("the_title_identifies_replacement_bags_sold_without_a"),
            )
        if not re.search(r"\bpump\b|\bepump\b", tl) and re.search(
            r"\bdual[\s-]*valve\b|\bblankets?\b|\bcomforters?\b|\bbedding\b|\bpillows?\b|\bhome\b|\bjumbo\b",
            tl,
        ):
            return (
                "home_travel_generic_valve",
                TRACK_NAME_BY_ID["home_travel_generic_valve"],
                message("the_title_identifies_general_purpose_valve_bags_for"),
            )

        # Priority 10: Unknown
        if re.search(r"\busb(?:/type-c)?\s+pump\b|\belectric\s+usb\s+pump\b", tl):
            return (
                "unknown",
                TRACK_NAME_BY_ID["unknown"],
                message("usb_or_type_c_is_listed_the_pump"),
            )
        if re.search(r"\belectric\s+pump\b|\bepump\b|\bpump\b", tl):
            return (
                "unknown",
                TRACK_NAME_BY_ID["unknown"],
                message("a_pump_is_included_but_its_type_and"),
            )
        return (
            "unknown",
            TRACK_NAME_BY_ID["unknown"],
            message("the_listing_does_not_specify_pump_inclusion_valve"),
        )

    base_id, base_name, base_reason = _title_only()
    final_id, final_name, final_reason = base_id, base_name, base_reason
    source = "title_sku"
    detail_snippet = ""
    detail_req_id = ""
    spec_conflict = ""

    if detail_record:
        detail_req_id = clean_text(detail_record.get("request_id"))
        bullets = [clean_text(b) for b in (detail_record.get("aboutItemFivePoint") or []) if clean_text(b)]
        d_price = to_float(detail_record.get("price"))
        d_title = clean_text(detail_record.get("title"))

        conflicts: list[str] = []
        snap_price = to_float(product.get("price"))
        if snap_price is not None and d_price is not None and abs(snap_price - d_price) >= 0.01:
            conflicts.append(message("price_at_collection_product_page", snap_price, d_price))
        if title and d_title and title.lower() != d_title.lower():
            conflicts.append(message("title_at_collection_product_page", title[:70], d_title[:70]))
        spec_conflict = join_messages("; ", conflicts)

        def first_matching_bullet(pattern: str) -> str:
            for b in bullets:
                if re.search(pattern, b, re.I):
                    return b
            return ""

        if base_id == "unknown":
            # Full priority-ordered detail override across all pump/structure tracks
            hp_bullet = first_matching_bullet(
                r"-?\b(?:35|60|70)\s*kpa\b|-?\b60000\s*pa\b|\bled\s+display\b|\bdigital\s+display\b|\bsmart\s+pump\b"
            )
            builtin_bullet = first_matching_bullet(r"\bbuilt[\s-]*in\s+pump\b|\bintegrated\s+pump\b")
            hand_bullet = first_matching_bullet(r"\bhand\s+pump\b|\bmanual\s+pump\b")
            cordless_bullet = first_matching_bullet(
                r"\bcordless\b|\bwireless\s+pump\b|\brechargeable\b|\b1500mah\b|\bbattery\b"
            )
            wired_bullet = first_matching_bullet(
                r"\bplug[\s-]*in\b|\bwired\s+(?:electric\s+)?pump\b|\bcorded\b|\bplug\s+into\s+(?:wall|outlet|socket)\b|\bac\s+power\b"
            )
            if hp_bullet:
                final_id = "digital_high_pressure_pump"
                final_reason = message("product_details_confirm_a_high_pressure_or_digital")
                source = "detail_aboutItemFivePoint_override"
                detail_snippet = hp_bullet
            elif builtin_bullet:
                final_id = "premium_integrated_system"
                final_reason = message("product_details_confirm_an_integrated_pump_the_original")
                source = "detail_aboutItemFivePoint_override"
                detail_snippet = builtin_bullet
            elif cordless_bullet and not wired_bullet:
                final_id = "cordless_rechargeable_pump_kit"
                final_reason = message("product_details_confirm_a_rechargeable_cordless_pump_the")
                source = "detail_aboutItemFivePoint_override"
                detail_snippet = cordless_bullet
            elif wired_bullet and not cordless_bullet:
                final_id = "usb_wired_pump_kit"
                final_reason = message("product_details_confirm_a_wired_pump_the_original")
                source = "detail_aboutItemFivePoint_override"
                detail_snippet = wired_bullet
            elif hand_bullet:
                final_id = "hand_pump_kit"
                final_reason = message("product_details_confirm_a_hand_pump_the_original")
                source = "detail_aboutItemFivePoint_override"
                detail_snippet = hand_bullet
            final_name = TRACK_NAME_BY_ID[final_id]
        elif base_id == "premium_integrated_system":
            cube_bullet = first_matching_bullet(r"packing\s+cube|compression\s+packing\s+system|ip67|tpu")
            if cube_bullet:
                source = "title_and_detail_confirmed"
                detail_snippet = cube_bullet
                final_reason = message("product_details_confirm_compression_packing_cubes", base_reason)
        elif base_id == "dirty_clothes_separation":
            dirty_bullet = first_matching_bullet(r"dirty|damp\s+clothes|separate\s+dirty")
            if dirty_bullet:
                source = "title_and_detail_confirmed"
                detail_snippet = dirty_bullet
                final_reason = message("product_details_confirm_separation_of_wet_or_dirty", base_reason)

    return {
        "track_id": final_id,
        "track_name": final_name,
        "track_evidence": final_reason,
        "track_classification_source": source,
        "track_title_only": base_id,
        "detail_evidence_snippet": detail_snippet,
        "detail_request_id": detail_req_id,
        "detail_spec_conflict": spec_conflict,
    }


def load_json_if_exists(path: Path) -> Any | None:
    if not path.exists():
        return None
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _iter_normalized_calls(payload: Any) -> list[dict[str, Any]]:
    """Normalize either real Setall `aisa_run` output (`calls: [...]`) or batch wrapper (`response.results`)."""
    if not isinstance(payload, dict):
        return []
    if isinstance(payload.get("calls"), list):
        return [c for c in payload["calls"] if isinstance(c, dict) and c.get("ok") is not False]
    resp = payload.get("response")
    if isinstance(resp, dict) and isinstance(resp.get("results"), list):
        req_calls = {c.get("call_id"): c for c in (payload.get("requests") or {}).get("calls") or [] if isinstance(c, dict)}
        out = []
        for r in resp["results"]:
            if isinstance(r, dict) and r.get("successful", True):
                cid = r.get("call_id")
                out.append(
                    {
                        "tool": r.get("tool", ""),
                        "ok": True,
                        "data": r.get("data"),
                        "request_id": r.get("request_id"),
                        "call_id": cid,
                        "arguments": req_calls.get(cid, {}).get("arguments"),
                    }
                )
        return out
    if "data" in payload and ("tool" in payload or "ok" in payload):
        return [payload] if payload.get("ok") is not False else []
    if "products" in payload or "isParentAsin" in payload or "projection" in payload:
        return [{"tool": "", "ok": True, "data": payload}]
    return []


def load_manifest_evidence(run_dir: Path, *, explicit_profile: str = "auto") -> dict[str, Any]:
    """Primary blank-input loader: reads `run-manifest.json` + `raw/*.json` from real Setall `aisa_run` calls."""
    manifest_path = run_dir / "run-manifest.json"
    if not manifest_path.exists():
        raise FileNotFoundError(
            f"Missing run-manifest.json in {run_dir}. Initialize a fresh run with `collect_stage.py init` first."
        )
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest_kw = clean_text(manifest.get("keyword"))
    marketplace = clean_text(manifest.get("marketplace") or "US").upper()
    category_label = clean_text(manifest.get("category_label") or manifest_kw)
    category_profile = detect_category_profile(manifest_kw, explicit_profile)

    page1: list[dict[str, Any]] = []
    page2: list[dict[str, Any]] = []
    p1_meta: dict[str, Any] = {"keyword": manifest_kw, "arguments": {"body": {"marketplace": marketplace}}}
    p2_meta: dict[str, Any] | None = None
    keepa_map: dict[str, dict[str, Any]] = {}
    parent_reverse_variations: dict[str, list[str]] = {}
    sif_identity: dict[str, dict[str, Any]] = {}
    child_sales_map: dict[str, dict[str, Any]] = {}
    detail_verification_map: dict[str, dict[str, Any]] = {}
    supplemental_items: list[dict[str, Any]] = []
    supp_queries_summary: list[dict[str, Any]] = []
    stage_ledger: list[dict[str, Any]] = []

    primary_page_idx = 0
    for item in manifest.get("ingested_files") or []:
        rel = item.get("relative_path", "")
        fpath = run_dir / rel
        if not fpath.exists():
            raise FileNotFoundError(f"Ingested raw file missing: {fpath}")
        expected_sha = item.get("sha256")
        if expected_sha and _sha256_file(fpath) != expected_sha:
            raise ValueError(f"Integrity check failed (SHA256 mismatch) for {fpath}")

        stage = item.get("stage", "")
        if stage in {
            "supplier_quotes",
            "merchant_assumptions",
            "negative_reviews",
            "keyword_competition",
            "compliance_checks",
            "social_feedback",
        }:
            continue
        meta = item.get("meta") or {}
        payload = json.loads(fpath.read_text(encoding="utf-8"))
        calls = _iter_normalized_calls(payload)
        stage_ledger.append(
            {
                "stage": stage,
                "label": item.get("label", ""),
                "file": rel,
                "source_origin": item.get("source_origin", ""),
                "sha256": item.get("sha256", ""),
                "ingested_at_utc": item.get("ingested_at_utc", ""),
                "call_count": len(calls),
                "reported_cost_usd": item.get("reported_cost_usd", 0.0),
            }
        )

        if stage == "primary_search":
            for c in calls:
                data = c.get("data") or {}
                prods = list(data.get("products") or [])
                if not prods:
                    continue
                primary_page_idx += 1
                c_meta = {
                    "call_id": c.get("call_id") or f"page{primary_page_idx}",
                    "tool": c.get("tool") or "post_linkfox_apis_v1_linkfox_sellersprite_productsearch",
                    "request_id": clean_text(c.get("request_id")) or None,
                    "source_file": rel,
                    "total": data.get("total"),
                    "keyword": data.get("keyword") or manifest_kw,
                    "dataSnapshotMonth": data.get("dataSnapshotMonth"),
                    "arguments": c.get("arguments") or {"body": {"marketplace": marketplace}},
                }
                if primary_page_idx == 1:
                    page1.extend(prods)
                    p1_meta = c_meta
                else:
                    page2.extend(prods)
                    p2_meta = c_meta

        elif stage == "keepa_identity":
            for c in calls:
                data = c.get("data") or {}
                if isinstance(data.get("projection"), list):
                    for entry in data["projection"]:
                        if entry.get("asin"):
                            keepa_map[entry["asin"]] = entry
                elif isinstance(data.get("products"), list):
                    for prod in data["products"]:
                        asin = clean_text(prod.get("asin"))
                        if not asin:
                            continue
                        keepa_map[asin] = {
                            "asin": asin,
                            "parent": clean_text(prod.get("parentAsin") or prod.get("parent")) or None,
                            "count": to_int(prod.get("monthlySold") if prod.get("monthlySold") is not None else prod.get("count")),
                            "productType": prod.get("productType"),
                        }

        elif stage == "keepa_reverse_parents":
            for c in calls:
                data = c.get("data") or {}
                for prod in data.get("products") or []:
                    p_asin = clean_text(prod.get("asin"))
                    if not p_asin:
                        continue
                    raw_vars = prod.get("variations") or []
                    var_asins: list[str] = []
                    for v in raw_vars:
                        if isinstance(v, str):
                            var_asins.append(v)
                        elif isinstance(v, dict) and v.get("asin"):
                            var_asins.append(clean_text(v["asin"]))
                    parent_reverse_variations[p_asin] = var_asins

        elif stage == "sif_identity":
            meta_asins = list(meta.get("asins") or [])
            for idx, c in enumerate(calls):
                data = c.get("data") or {}
                asin = clean_text(
                    data.get("asin")
                    or (c.get("arguments") or {}).get("body", {}).get("asin")
                    or (meta_asins[idx] if idx < len(meta_asins) else "")
                )
                if asin and "isParentAsin" in data:
                    sif_identity[asin] = {
                        "isParentAsin": data.get("isParentAsin"),
                        "hasVaiants": data.get("hasVaiants", data.get("hasVariants")),
                        "request_id": clean_text(c.get("request_id")) or None,
                        "source_file": rel,
                    }

        elif stage == "variation_probe":
            for c in calls:
                data = c.get("data") or {}
                for prod in data.get("products") or []:
                    asin = clean_text(prod.get("asin"))
                    child_u = to_int(prod.get("variant30DayUnits"))
                    if asin and child_u is not None:
                        child_sales_map[asin] = {
                            "child_variant_30d_units": child_u,
                            "units_at_probe": to_int(prod.get("monthlySalesUnits")),
                            "source": f"sellersprite_showVariation_Y:{rel}",
                            "request_id": clean_text(c.get("request_id")) or None,
                        }

        elif stage == "detail_verification":
            for c in calls:
                req_id = clean_text(c.get("request_id"))
                data = c.get("data") or {}
                prods = data.get("products") or data.get("data") or []
                if isinstance(prods, dict):
                    prods = prods.get("products") or [prods]
                for dp in prods:
                    asin = clean_text(dp.get("asin"))
                    if not asin:
                        continue
                    detail_verification_map[asin] = {
                        "asin": asin,
                        "title": clean_text(dp.get("title")),
                        "price": to_float(dp.get("price")),
                        "aboutItemFivePoint": list(dp.get("aboutItemFivePoint") or []),
                        "request_id": req_id,
                        "source_file": rel,
                        "tool": clean_text(c.get("tool")),
                    }

        elif stage == "supplemental_search":
            supp_rec_by_idx = {
                int(r["call_index"]): r
                for r in (item.get("supplemental_query_records") or [])
                if isinstance(r, dict) and "call_index" in r
            }
            meta_queries = meta.get("queries") if isinstance(meta.get("queries"), list) else []
            canon_kw_to_id = {
                "hanging vacuum storage bags for clothes": ("hanging", None),
                "travel vacuum bags digital display pump": ("display", None),
                "vacuum packing cubes": ("integrated", 70),
            }
            # Preserve raw positional index when matching supplemental_query_records / meta.queries
            raw_calls_list = (
                payload.get("calls")
                if isinstance(payload, dict) and isinstance(payload.get("calls"), list)
                else calls
            )
            for raw_idx, c in enumerate(raw_calls_list):
                if not isinstance(c, dict) or c.get("ok") is False:
                    continue
                data = c.get("data") if isinstance(c.get("data"), dict) else {}
                prods = list(data.get("products") or [])
                req_body = (c.get("arguments") or {}).get("body") if isinstance(c.get("arguments"), dict) else {}
                req_body = req_body if isinstance(req_body, dict) else {}
                srec = supp_rec_by_idx.get(raw_idx) or {}
                mq = meta_queries[raw_idx] if raw_idx < len(meta_queries) and isinstance(meta_queries[raw_idx], dict) else {}

                kw = clean_text(
                    srec.get("keyword")
                    or mq.get("keyword")
                    or req_body.get("keyword")
                    or data.get("keyword")
                    or (prods[0].get("keyword") if prods and isinstance(prods[0], dict) else "")
                    or meta.get("keyword")
                )
                canon_match = canon_kw_to_id.get(kw.lower())
                cid = clean_text(
                    srec.get("call_id")
                    or mq.get("call_id")
                    or c.get("call_id")
                    or (canon_match[0] if canon_match else "")
                    or meta.get("call_id")
                    or item.get("label")
                    or f"supp-{raw_idx + 1}"
                )
                min_price = srec.get("minPrice")
                if min_price is None:
                    min_price = mq.get("minPrice")
                if min_price is None:
                    min_price = req_body.get("minPrice", meta.get("minPrice"))
                if min_price is None and canon_match:
                    min_price = canon_match[1]

                supp_queries_summary.append(
                    {
                        "file": rel,
                        "call_id": cid,
                        "keyword": kw,
                        "minPrice": min_price,
                        "returned_count": len(prods),
                        "total_matched": data.get("total"),
                        "request_id": clean_text(c.get("request_id")) or None,
                        "dataSnapshotMonth": data.get("dataSnapshotMonth"),
                    }
                )
                for rank_i, p in enumerate(prods, 1):
                    supplemental_items.append(
                        {
                            "source_file": rel,
                            "call_id": cid,
                            "query_keyword": kw,
                            "query_rank": rank_i,
                            "product": p,
                        }
                    )

    provenance = {
        "input_mode": "waka_aisa_manifest",
        "run_id": manifest.get("run_id"),
        "marketplace": marketplace,
        "category_label": category_label,
        "page1": p1_meta,
        "page2": p2_meta,
        "stage_ledger": stage_ledger,
        "supplemental_queries": supp_queries_summary,
        "detail_verification_request_ids": sorted(
            {v["request_id"] for v in detail_verification_map.values() if v.get("request_id")}
        ),
    }

    import merchant_decisions as md_mod

    stage2_inputs = md_mod.load_stage2_inputs(run_dir, manifest)

    return {
        "page1": page1,
        "page2": page2,
        "keepa_map": keepa_map,
        "sif_identity": sif_identity,
        "parent_reverse_variations": parent_reverse_variations,
        "child_sales_map": child_sales_map,
        "target_var_groups": [],
        "detail_verification_map": detail_verification_map,
        "supplemental_items": supplemental_items,
        "provenance": provenance,
        "collection_date_default": clean_text(manifest.get("collection_date")),
        "category_profile": category_profile,
        "category_label": category_label,
        "stage2_inputs": stage2_inputs,
    }


def extract_sellersprite_products(
    payload: dict[str, Any], call_id: str | None = None
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    results = payload.get("response", {}).get("results", [])
    req_calls = {c.get("call_id"): c for c in payload.get("requests", {}).get("calls", [])}
    target = None
    for item in results:
        if call_id is None or item.get("call_id") == call_id:
            target = item
            break
    if not target and results:
        target = results[0]
    if not target:
        return [], {}
    data = target.get("data") or {}
    meta = {
        "call_id": target.get("call_id"),
        "tool": target.get("tool"),
        "request_id": target.get("request_id"),
        "customer_cost_micros_usd": target.get("customer_cost_micros_usd"),
        "total": data.get("total"),
        "keyword": data.get("keyword"),
        "dataSnapshotMonth": data.get("dataSnapshotMonth"),
        "arguments": req_calls.get(target.get("call_id"), {}).get("arguments"),
    }
    return list(data.get("products") or []), meta


def load_compound_evidence(evidence_dir: Path, *, explicit_profile: str = "auto") -> dict[str, Any]:
    """Legacy archive-replay loader (only invoked when explicitly opted in)."""
    p1_raw = load_json_if_exists(evidence_dir / "aisa-samples.json")
    if p1_raw is None:
        raise FileNotFoundError(f"Missing required legacy replay file: {evidence_dir / 'aisa-samples.json'}")
    p1_products, p1_meta = extract_sellersprite_products(p1_raw, "top100")

    p2_raw = load_json_if_exists(evidence_dir / "aisa-page2.json")
    p2_products: list[dict[str, Any]] = []
    p2_meta: dict[str, Any] = {}
    if p2_raw is not None:
        p2_products, p2_meta = extract_sellersprite_products(p2_raw, "page2")

    k1_raw = load_json_if_exists(evidence_dir / "keepa-identity-projection.json") or {}
    k2_raw = load_json_if_exists(evidence_dir / "keepa-page2-projection.json") or {}
    keepa_map: dict[str, dict[str, Any]] = {}
    for entry in (k1_raw.get("projection") or []) + (k2_raw.get("projection") or []):
        if entry.get("asin"):
            keepa_map[entry["asin"]] = entry

    followup = load_json_if_exists(evidence_dir / "followup-evidence.json") or {}
    sif_identity: dict[str, dict[str, Any]] = {}
    for item in followup.get("sifCommerce") or []:
        asin = item.get("id")
        data = item.get("data") or {}
        if asin and asin != "keyword" and "isParentAsin" in data:
            sif_identity[asin] = {
                "isParentAsin": data.get("isParentAsin"),
                "hasVaiants": data.get("hasVaiants"),
                "rows": data.get("rows"),
                "request_id": item.get("request"),
            }

    parent_reverse_variations: dict[str, list[str]] = {}
    for item in followup.get("identity") or []:
        for prod in item.get("products") or []:
            if prod.get("asin") and prod.get("variations") is not None:
                parent_reverse_variations[prod["asin"]] = list(prod.get("variations") or [])

    child_sales_map: dict[str, dict[str, Any]] = {}
    var_block = followup.get("variation") or {}
    for row in var_block.get("rows") or []:
        asin = row.get("asin")
        if asin and row.get("child") is not None:
            child_sales_map[asin] = {
                "child_variant_30d_units": to_int(row.get("child")),
                "units_at_probe": to_int(row.get("units")),
                "source": "sellersprite_showVariation_Y_page1",
                "request_id": var_block.get("request_id"),
            }

    target_var_groups: list[dict[str, Any]] = []
    for res in (followup.get("targetVariation") or {}).get("results") or []:
        target_var_groups.append(res)
        for row in res.get("rows") or []:
            asin = row.get("asin")
            if asin and row.get("child") is not None:
                child_sales_map[asin] = {
                    "child_variant_30d_units": to_int(row.get("child")),
                    "units_at_probe": to_int(row.get("units")),
                    "source": f"sellersprite_showVariation_Y_targeted:{res.get('id')}",
                    "request_id": res.get("request"),
                }

    supp_tracks: list[dict[str, Any]] = []
    supp_queries_summary: list[dict[str, Any]] = []
    for fname in ("supplemental-track-candidates.json", "supplemental-premium-candidates.json"):
        raw = load_json_if_exists(evidence_dir / fname)
        if not raw:
            continue
        req_calls = {c.get("call_id"): c for c in raw.get("requests", {}).get("calls", [])}
        for res in raw.get("response", {}).get("results", []):
            cid = res.get("call_id") or fname
            data = res.get("data") or {}
            prods = list(data.get("products") or [])
            req_args = req_calls.get(cid, {}).get("arguments", {}).get("body", {})
            supp_queries_summary.append(
                {
                    "file": fname,
                    "call_id": cid,
                    "keyword": req_args.get("keyword") or data.get("keyword"),
                    "minPrice": req_args.get("minPrice"),
                    "returned_count": len(prods),
                    "total_matched": data.get("total"),
                    "request_id": res.get("request_id"),
                    "dataSnapshotMonth": data.get("dataSnapshotMonth"),
                }
            )
            for idx, p in enumerate(prods, 1):
                supp_tracks.append(
                    {
                        "source_file": fname,
                        "call_id": cid,
                        "query_keyword": req_args.get("keyword") or data.get("keyword") or "",
                        "query_rank": idx,
                        "product": p,
                    }
                )

    detail_verification_map: dict[str, dict[str, Any]] = {}
    detail_verification_req_ids: list[str] = []
    detail_raw = load_json_if_exists(evidence_dir / "representative-detail-verification.json")
    if detail_raw:
        for res in detail_raw.get("response", {}).get("results", []):
            req_id = clean_text(res.get("request_id"))
            if req_id:
                detail_verification_req_ids.append(req_id)
            data = res.get("data") or {}
            prods = data.get("products") or data.get("data") or []
            if isinstance(prods, dict):
                prods = prods.get("products") or [prods]
            for dp in prods:
                asin = clean_text(dp.get("asin"))
                if not asin:
                    continue
                detail_verification_map[asin] = {
                    "asin": asin,
                    "title": clean_text(dp.get("title")),
                    "price": to_float(dp.get("price")),
                    "aboutItemFivePoint": list(dp.get("aboutItemFivePoint") or []),
                    "request_id": req_id,
                    "tool": clean_text(res.get("tool")),
                }

    kw = clean_text(p1_meta.get("keyword"))
    profile = detect_category_profile(kw, explicit_profile)
    provenance = {
        "input_mode": "legacy_archive_replay",
        "page1": p1_meta,
        "page2": p2_meta if p2_products else None,
        "keepa_page1_request_id": k1_raw.get("request_id"),
        "keepa_page2_request_id": k2_raw.get("request_id"),
        "detail_verification_request_ids": detail_verification_req_ids,
        "supplemental_queries": supp_queries_summary,
    }

    return {
        "page1": p1_products,
        "page2": p2_products,
        "keepa_map": keepa_map,
        "sif_identity": sif_identity,
        "parent_reverse_variations": parent_reverse_variations,
        "child_sales_map": child_sales_map,
        "target_var_groups": target_var_groups,
        "detail_verification_map": detail_verification_map,
        "supplemental_items": supp_tracks,
        "provenance": provenance,
        "category_profile": profile,
        "category_label": kw,
    }


def build_47col_row(rank: int, product: dict[str, Any], resolved_parent: str) -> dict[str, Any]:
    node_path = clean_text(product.get("nodeLabelPath"))
    bs_node = node_path.split(":")[-1].strip() if node_path else ""
    pkg_w_num, pkg_w_unit = parse_package_weight(product.get("packageWeight"))
    asin = clean_text(product.get("asin"))
    asin_url = clean_text(product.get("asinUrl")) or (f"https://www.amazon.com/dp/{asin}" if asin else "")

    row: dict[str, Any] = {
        "销量排名": rank,
        "主图": clean_text(product.get("imageUrl")),
        "ASIN": asin,
        "父ASIN": resolved_parent,  # Never backfilled when unresolved.
        "品牌": clean_text(product.get("brand")),
        "标题": clean_text(product.get("title")),
        "当前售价": clean_positive_price(product.get("price")),
        "Prime价": clean_positive_price(product.get("primePrice")),  # Sentinel -1 / <=0 cleaned to blank
        "毛利率": product.get("profit") if product.get("profit") is not None else "",
        "FBA配送费": clean_non_negative_number(product.get("fba")),
        "月销量(精灵估算)": product.get("monthlySalesUnits") if product.get("monthlySalesUnits") is not None else "",
        "月销量增速": product.get("monthlySalesUnitsGrowthRate") if product.get("monthlySalesUnitsGrowthRate") is not None else "",
        "近30天月销售额": product.get("monthlySalesRevenue") if product.get("monthlySalesRevenue") is not None else "",
        "大类BSR": product.get("bsr") if product.get("bsr") is not None else "",
        "BSR增速": product.get("bsrGrowthRate") if product.get("bsrGrowthRate") is not None else "",
        "星级": product.get("rating") if product.get("rating") is not None else "",
        "评论数": product.get("ratings") if product.get("ratings") is not None else "",
        "留评率": product.get("ratingsRate") if product.get("ratingsRate") is not None else "",
        "Listing质量分": product.get("listingQualityScore") if product.get("listingQualityScore") is not None else "",
        "上架时间": clean_text(product.get("availableDateString")),
        "配送方式": clean_text(product.get("fulfillment")),
        "BS节点": bs_node,
        "类目路径": node_path,
        "类目ID": clean_text(product.get("nodeId")),
        "卖家数": product.get("sellerNum") if product.get("sellerNum") is not None else "",
        # SellerSprite columns metadata explicitly labels sellerName as "BuyBox卖家".
        "Buy Box卖家": clean_text(product.get("sellerName")),
        "变体数": product.get("variationNum") if product.get("variationNum") is not None else "",
        "包装重量": pkg_w_num,
        "重量单位": pkg_w_unit,
        "包装尺寸": clean_text(product.get("packageDimensions")),
        "尺寸类型": clean_text(product.get("packageDimensionType")),
        "Badge标识": format_badge_summary(product.get("badge")),
        "Best Seller": clean_text(product.get("badgeBestSeller")),
        "Amazon's Choice": clean_text(product.get("badgeAmazonChoice")),
        "A+页面": clean_text(product.get("badgeEbc")),
        "视频": clean_text(product.get("badgeVideo")),
        "商品链接": asin_url,
        "averagePrice": clean_positive_price(product.get("averagePrice")),
        "dataSnapshotMonth": clean_text(product.get("dataSnapshotMonth")),
        "dimension": clean_text(product.get("dimension")),
        "keyword": clean_text(product.get("keyword")),
        "nodeIdPath": clean_text(product.get("nodeIdPath")),
        "sellerId": clean_text(product.get("sellerId")),
        "sellerNation": clean_text(product.get("sellerNation")),
        "sku": clean_text(product.get("sku")),
        "sourceTool": clean_text(product.get("sourceTool")),
        "weight": clean_text(product.get("weight")),
    }
    return row


def detect_row_anomalies(rec: dict[str, Any]) -> list[str]:
    flags: list[str] = []
    bsr = rec.get("bsr")
    units = rec.get("parent_level_monthly_sales_units") or 0
    rev = rec.get("parent_level_monthly_sales_revenue") or 0.0
    price = rec.get("price_usd")
    rating = rec.get("rating")
    ratings_cnt = rec.get("ratings_count")
    growth = to_float(rec.get("raw_product", {}).get("monthlySalesUnitsGrowthRate"))

    if (bsr is not None and bsr > 100_000 and units >= 500) or (
        ratings_cnt is not None and ratings_cnt <= 10 and units >= 1000
    ):
        flags.append("bsr_sales_divergence")
    if price is not None and price > 0 and units > 0 and rev > 0:
        expected = price * units
        ratio = rev / expected
        if abs(ratio - 1.0) > 0.15:
            flags.append(f"price_rev_mismatch(implied=${rev/units:.2f})")
    if rating is not None and rating <= 3.8 and rev >= 20_000:
        flags.append("low_rating_high_rev")
    if growth is not None and growth >= 1000:
        flags.append(f"extreme_growth({growth:.0f})")
    return flags


def compute_distribution(
    records: list[dict[str, Any]],
    bin_key: str,
    ordered_bins: list[tuple[str, str]],
) -> dict[str, Any]:
    """Compute observed bin counts using valid non-missing denominator."""
    frozen_n = len(records)
    counts = Counter(r[bin_key] for r in records)
    missing_count = counts.get("未知", 0)
    valid_denom = frozen_n - missing_count
    bins_out: list[dict[str, Any]] = []
    for label, edge_def in ordered_bins:
        cnt = counts.get(label, 0)
        if label == "未知":
            bins_out.append(
                {
                    "bin": label,
                    "edge": edge_def,
                    "count": cnt,
                    "share_pct": None,
                    "valid_denominator": valid_denom,
                    "frozen_sample_size": frozen_n,
                    "is_missing_row": True,
                }
            )
        else:
            pct = round((cnt / valid_denom * 100.0), 2) if valid_denom > 0 else 0.0
            bins_out.append(
                {
                    "bin": label,
                    "edge": edge_def,
                    "count": cnt,
                    "share_pct": pct,
                    "valid_denominator": valid_denom,
                    "frozen_sample_size": frozen_n,
                    "is_missing_row": False,
                }
            )
    return {
        "frozen_sample_size": frozen_n,
        "valid_denominator": valid_denom,
        "missing_count": missing_count,
        "bins": bins_out,
    }


def compute_price_band_detail(records: list[dict[str, Any]]) -> dict[str, Any]:
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in records:
        grouped[r["price_bin"]].append(r)
    frozen_n = len(records)
    missing_count = len(grouped.get("未知", []))
    valid_denom = frozen_n - missing_count
    total_units_all = sum(r["parent_level_monthly_sales_units"] or 0 for r in records)
    rows: list[dict[str, Any]] = []
    for label, edge_def in PRICE_BINS:
        items = grouped.get(label, [])
        ratings = [to_float(x["rating"]) for x in items if to_float(x["rating"]) is not None]
        reviews = [to_int(x["ratings_count"]) for x in items if to_int(x["ratings_count"]) is not None]
        units = [
            to_int(x["parent_level_monthly_sales_units"])
            for x in items
            if to_int(x["parent_level_monthly_sales_units"]) is not None
        ]
        u_sum = sum(units)
        share = None if label == "未知" else (round(len(items) / valid_denom * 100.0, 2) if valid_denom > 0 else 0.0)
        u_share = round(u_sum / total_units_all * 100.0, 2) if total_units_all > 0 else 0.0
        rows.append(
            {
                "price_bin": label,
                "edge": edge_def,
                "count": len(items),
                "share_pct": share,
                "valid_denominator": valid_denom,
                "frozen_sample_size": frozen_n,
                "avg_rating": round(sum(ratings) / len(ratings), 2) if ratings else None,
                "avg_reviews": round(sum(reviews) / len(reviews), 1) if reviews else None,
                "parent_units_sum": u_sum,
                "parent_units_share_pct": u_share,
            }
        )
    return {
        "frozen_sample_size": frozen_n,
        "valid_denominator": valid_denom,
        "missing_count": missing_count,
        "rows": rows,
    }


def _parse_iso_date(val: str) -> date | None:
    s = clean_text(val)
    if not s:
        return None
    for fmt_len in (10, 7):
        part = s[:fmt_len]
        if fmt_len == 10 and re.match(r"^\d{4}-\d{2}-\d{2}$", part):
            try:
                return date.fromisoformat(part)
            except ValueError:
                return None
        if fmt_len == 7 and re.match(r"^\d{4}-\d{2}$", part):
            try:
                return date.fromisoformat(part + "-01")
            except ValueError:
                return None
    return None


def compute_supply_profile(admitted: list[dict[str, Any]], collection_date_str: str) -> dict[str, Any]:
    ref_date = _parse_iso_date(collection_date_str) or date.today()
    cutoff_6m = ref_date - timedelta(days=180)
    cutoff_12m = ref_date - timedelta(days=365)

    dated_valid = 0
    new_6m = 0
    new_12m = 0
    nations: Counter[str] = Counter()
    nodes: Counter[str] = Counter()
    dim_types: Counter[str] = Counter()
    fba_fees: list[float] = []
    profits: list[float] = []
    all_vars: list[int] = []
    top10_vars: list[int] = []

    # Identify brands that already operate mature (>12m) listings in this cohort
    mature_brands: set[str] = set()
    for r in admitted:
        dt = _parse_iso_date(r.get("available_date", ""))
        b_key = (r.get("brand") or "").strip().lower()
        if dt is not None and dt < cutoff_12m and b_key:
            mature_brands.add(b_key)

    newcomer_pool: list[dict[str, Any]] = []
    new_6m_non_incumbent = 0
    new_12m_non_incumbent = 0

    for idx, r in enumerate(admitted):
        raw = r["raw_product"]
        dt = _parse_iso_date(r.get("available_date", ""))
        b_raw = r.get("brand") or message("brand_unspecified")
        b_key = b_raw.strip().lower()
        v_num = to_int(raw.get("variationNum"))
        if v_num is not None and v_num >= 0:
            all_vars.append(v_num)
            if idx < 10:
                top10_vars.append(v_num)

        if dt is not None:
            dated_valid += 1
            is_incumbent = bool(b_key and b_key in mature_brands)
            if dt >= cutoff_6m:
                new_6m += 1
                if not is_incumbent:
                    new_6m_non_incumbent += 1
            if dt >= cutoff_12m:
                new_12m += 1
                if not is_incumbent:
                    new_12m_non_incumbent += 1
                newcomer_pool.append(
                    {
                        "rank": r.get("frozen_top100_rank"),
                        "asin": r["asin"],
                        "asin_url": r["asin_url"],
                        "brand": b_raw,
                        "brand_background": message("established_brand") if is_incumbent else message("new_entrant"),
                        "available_date": r.get("available_date") or "",
                        "age_bucket": message("6_months") if dt >= cutoff_6m else message("6_12_months"),
                        "price_usd": r.get("price_usd"),
                        "monthly_units": r.get("parent_level_monthly_sales_units"),
                        "monthly_revenue_usd": r.get("parent_level_monthly_sales_revenue"),
                        "rating": r.get("rating"),
                        "ratings_count": r.get("ratings_count"),
                        "variation_num": v_num,
                        "track_name": r.get("track_name") or "",
                        "has_anomaly": bool(r.get("anomaly_flags")),
                    }
                )
        nat = clean_text(raw.get("sellerNation")) or message("unknown")
        nations[nat] += 1
        nodes[r.get("node_leaf") or message("unknown")] += 1
        dim_types[clean_text(raw.get("packageDimensionType")) or message("unknown")] += 1
        fee = to_float(raw.get("fba"))
        if fee is not None and fee >= 0:
            fba_fees.append(fee)
        prof = to_float(raw.get("profit"))
        if prof is not None:
            profits.append(prof)

    def _med(vals: list[float]) -> float | None:
        if not vals:
            return None
        s = sorted(vals)
        mid = len(s) // 2
        if len(s) % 2 == 1:
            return round(s[mid], 2)
        return round((s[mid - 1] + s[mid]) / 2.0, 2)

    newcomer_pool.sort(
        key=lambda x: (
            1 if x["has_anomaly"] else 0,
            -(x["monthly_revenue_usd"] or 0.0),
            x["rank"] or 9999,
        )
    )
    newcomer_cases = newcomer_pool[:5]
    nc_revs = [float(x["ratings_count"]) for x in newcomer_cases if x["ratings_count"] is not None]
    nc_prices = [float(x["price_usd"]) for x in newcomer_cases if x["price_usd"] is not None]

    # Variation matrix & review-sharing profile
    multi_var_cnt = sum(1 for v in all_vars if v >= 3)
    single_sku_cnt = sum(1 for v in all_vars if v <= 1)
    var_valid = len(all_vars)
    multi_var_pct = round(multi_var_cnt / var_valid * 100.0, 1) if var_valid else None
    single_sku_pct = round(single_sku_cnt / var_valid * 100.0, 1) if var_valid else None
    top10_var_avg = round(sum(top10_vars) / len(top10_vars), 1) if top10_vars else None
    top10_var_med = _med([float(v) for v in top10_vars])
    if var_valid == 0:
        var_strategy = message("variation_counts_are_missing_inspect_the_top_10")
    elif (top10_var_med is not None and top10_var_med >= 5) or (multi_var_pct is not None and multi_var_pct >= 50.0):
        var_strategy = (
            message("leading_listings_pool_reviews_across_variants_test_conversion")
        )
    elif (top10_var_med is not None and top10_var_med <= 2) and (single_sku_pct is not None and single_sku_pct >= 50.0):
        var_strategy = (
            message("most_leaders_have_a_narrow_range_focus_on")
        )
    else:
        var_strategy = (
            message("both_approaches_appear_in_the_sample_test_one")
        )

    fba_fees_sorted = sorted(fba_fees)
    fba_med = _med(fba_fees_sorted)
    n = len(admitted)
    cn_hk = nations.get("CN", 0) + nations.get("HK", 0)
    return {
        "reference_date": ref_date.isoformat(),
        "dated_valid_count": dated_valid,
        "new_6m_count": new_6m,
        "new_6m_share_pct": round(new_6m / dated_valid * 100.0, 2) if dated_valid else 0.0,
        "new_12m_count": new_12m,
        "new_12m_share_pct": round(new_12m / dated_valid * 100.0, 2) if dated_valid else 0.0,
        "new_6m_non_incumbent_count": new_6m_non_incumbent,
        "new_12m_non_incumbent_count": new_12m_non_incumbent,
        "newcomer_cases": newcomer_cases,
        "newcomer_median_reviews": _med(nc_revs),
        "newcomer_median_price": _med(nc_prices),
        "variation_profile": {
            "valid_count": var_valid,
            "avg_variations": round(sum(all_vars) / var_valid, 1) if var_valid else None,
            "median_variations": _med([float(v) for v in all_vars]),
            "top10_avg_variations": top10_var_avg,
            "top10_median_variations": top10_var_med,
            "multi_var_count": multi_var_cnt,
            "multi_var_share_pct": multi_var_pct,
            "single_sku_count": single_sku_cnt,
            "single_sku_share_pct": single_sku_pct,
            "strategy_hint": var_strategy,
        },
        "seller_nation_counts": dict(nations.most_common()),
        "cn_hk_count": cn_hk,
        "cn_hk_share_pct": round(cn_hk / n * 100.0, 2) if n else 0.0,
        "bs_node_counts": dict(nodes.most_common(6)),
        "dimension_type_counts": dict(dim_types.most_common(5)),
        "fba_fee_median": fba_med,
        "fba_fee_min": round(min(fba_fees_sorted), 2) if fba_fees_sorted else None,
        "fba_fee_max": round(max(fba_fees_sorted), 2) if fba_fees_sorted else None,
        "platform_gross_margin_median_pct": _med(profits),
    }


def select_benchmark_pair(admitted: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Deterministically select two same-band/same-spec primary benchmarks plus an optional high-price contrast."""
    if len(admitted) < 2:
        return None

    clean_items = [r for r in admitted if not r.get("anomaly_flags")]
    pool = clean_items if len(clean_items) >= 2 else admitted

    # Benchmark A: Mainstream revenue leader (preferring classified track and $15-$50 core band)
    mainstream = [
        r
        for r in pool
        if r.get("track_id") != "unknown" and 15.0 <= (r.get("price_usd") or 0.0) <= 50.0
    ]
    cand_a_pool = mainstream or [r for r in pool if r.get("track_id") != "unknown"] or pool
    bench_a = max(
        cand_a_pool,
        key=lambda r: (r.get("parent_level_monthly_sales_revenue") or 0.0, -(r.get("frozen_top100_rank") or 9999)),
    )

    # Benchmark B: Same price-band & same spec/track contrasting brand for apples-to-apples sourcing comparison
    other_brand = [r for r in pool if (r.get("brand") or "").lower() != (bench_a.get("brand") or "").lower()]
    if not other_brand:
        other_brand = [r for r in admitted if r["asin"] != bench_a["asin"]]

    a_track = bench_a.get("track_id")
    a_pbin = bench_a.get("price_bin")
    a_pack_bin = bench_a.get("pack_size_bin")
    a_price = bench_a.get("price_usd") or 0.0

    same_band_same_spec = [
        r
        for r in other_brand
        if r.get("track_id") == a_track
        and r.get("price_bin") == a_pbin
        and (not a_pack_bin or a_pack_bin == "未知" or r.get("pack_size_bin") == a_pack_bin)
    ]
    same_band_same_track = [
        r for r in other_brand if r.get("track_id") == a_track and r.get("price_bin") == a_pbin
    ]
    near_price_same_track = [
        r
        for r in other_brand
        if r.get("track_id") == a_track and abs((r.get("price_usd") or 0.0) - a_price) <= 12.0
    ]
    same_band_any = [
        r for r in other_brand if r.get("price_bin") == a_pbin and r.get("track_id") != "unknown"
    ]

    if same_band_same_spec:
        bench_b = max(
            same_band_same_spec,
            key=lambda r: (r.get("parent_level_monthly_sales_revenue") or 0.0, -(r.get("frozen_top100_rank") or 9999)),
        )
        b_role = message("same_price_band_and_specification")
    elif same_band_same_track:
        bench_b = max(
            same_band_same_track,
            key=lambda r: (r.get("parent_level_monthly_sales_revenue") or 0.0, -(r.get("frozen_top100_rank") or 9999)),
        )
        b_role = message("same_price_band_and_segment")
    elif near_price_same_track:
        bench_b = max(
            near_price_same_track,
            key=lambda r: (r.get("parent_level_monthly_sales_revenue") or 0.0, -(r.get("frozen_top100_rank") or 9999)),
        )
        b_role = message("same_segment_adjacent_price_band")
    elif same_band_any:
        bench_b = max(
            same_band_any,
            key=lambda r: (r.get("parent_level_monthly_sales_revenue") or 0.0, -(r.get("frozen_top100_rank") or 9999)),
        )
        b_role = message("different_design_in_the_same_price_band")
    else:
        bench_b = max(
            other_brand,
            key=lambda r: (r.get("parent_level_monthly_sales_revenue") or 0.0, -(r.get("frozen_top100_rank") or 9999)),
        )
        b_role = message("alternative_benchmark")

    # Optional high-ticket contrast (>= $45, clean, distinct brand from A and B)
    used_asins = {bench_a["asin"], bench_b["asin"]}
    high_ticket_pool = [
        r
        for r in pool
        if r["asin"] not in used_asins
        and (r.get("price_usd") or 0.0) >= 45.0
        and (r.get("rating") or 0.0) >= 4.2
        and r.get("track_id") != "unknown"
    ]
    high_ticket = (
        max(
            high_ticket_pool,
            key=lambda r: (
                1 if r.get("track_id") != a_track else 0,
                r.get("parent_level_monthly_sales_revenue") or 0.0,
            ),
        )
        if high_ticket_pool
        else None
    )

    def _pack_bench(r: dict[str, Any], role: str) -> dict[str, Any]:
        raw = r["raw_product"]
        avg_p = to_float(raw.get("averagePrice"))
        return {
            "role": role,
            "frozen_rank": r.get("frozen_top100_rank"),
            "asin": r["asin"],
            "parent_asin": r["parent_asin"],
            "brand": r["brand"] or message("brand_unspecified"),
            "title": r["title"],
            "asin_url": r["asin_url"],
            "image_url": r["image_url"],
            "track_id": r["track_id"],
            "track_name": r["track_name"],
            "price_usd": r["price_usd"],
            "average_price_usd": avg_p if (avg_p is not None and avg_p > 0) else None,
            "pack_size": r.get("pack_size"),
            "monthly_units": r["parent_level_monthly_sales_units"],
            "monthly_revenue_usd": r["parent_level_monthly_sales_revenue"],
            "bsr": r["bsr"],
            "rating": r["rating"],
            "ratings_count": r["ratings_count"],
            "available_date": r["available_date"],
            "fba_fee": to_float(raw.get("fba")),
            "platform_gross_margin_pct": to_float(raw.get("profit")),
            "package_weight": clean_text(raw.get("packageWeight")),
            "variation_num": to_int(raw.get("variationNum")),
        }

    a_obj = _pack_bench(bench_a, message("leading_seller_in_the_core_segment"))
    b_obj = _pack_bench(bench_b, b_role)
    hc_obj = _pack_bench(high_ticket, message("optional_premium_comparison")) if high_ticket is not None else None

    price_diff = (
        round((b_obj["price_usd"] or 0.0) - (a_obj["price_usd"] or 0.0), 2)
        if a_obj["price_usd"] is not None and b_obj["price_usd"] is not None
        else None
    )
    rev_ratio = (
        round((a_obj["monthly_revenue_usd"] or 0.0) / b_obj["monthly_revenue_usd"], 1)
        if a_obj["monthly_revenue_usd"] and b_obj["monthly_revenue_usd"]
        else None
    )
    review_ratio = (
        round((a_obj["ratings_count"] or 0) / max(1, b_obj["ratings_count"] or 1), 1)
        if a_obj["ratings_count"] is not None and b_obj["ratings_count"] is not None
        else None
    )
    return {
        "benchmark_a": a_obj,
        "benchmark_b": b_obj,
        "high_ticket_contrast": hc_obj,
        "differences": {
            "price_gap_usd": price_diff,
            "revenue_ratio_a_over_b": rev_ratio,
            "review_barrier_ratio_a_over_b": review_ratio,
            "same_track": a_obj["track_id"] == b_obj["track_id"],
            "same_price_band": bench_a.get("price_bin") == bench_b.get("price_bin"),
        },
    }


def build_first_batch(
    evidence: dict[str, Any],
    *,
    top_n: int = 100,
    collection_date: str = "",
    category_profile: str = "",
    report_mode: str = "auto",
    target_asins: list[str] | None = None,
    contrast_asin: str = "",
    assumptions_override: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Run deterministic candidate audit, dedup, track classification, binning, anomalies, benchmarks, and optional Stage-2 merchant decisions."""
    primary_kw = clean_text((evidence.get("provenance") or {}).get("page1", {}).get("keyword"))
    profile = category_profile or evidence.get("category_profile") or detect_category_profile(primary_kw)
    active_tracks = TRACK_ORDER if profile == "travel_vacuum_bags" else GENERIC_TRACK_ORDER
    eff_collection_date = collection_date.strip() or evidence.get("collection_date_default") or message("not_provided")

    combined: list[tuple[int, int, dict[str, Any]]] = []
    seen_asins: set[str] = set()
    raw_rank = 0
    for page_num, plist in ((1, evidence["page1"]), (2, evidence["page2"])):
        for p in plist:
            asin = clean_text(p.get("asin"))
            if not asin or asin in seen_asins:
                continue
            seen_asins.add(asin)
            raw_rank += 1
            combined.append((raw_rank, page_num, p))

    keepa_map = evidence["keepa_map"]
    sif_identity = evidence["sif_identity"]
    child_sales_map = evidence["child_sales_map"]
    parent_reverse_variations = evidence["parent_reverse_variations"]
    detail_verification_map = evidence.get("detail_verification_map") or {}

    staged: list[dict[str, Any]] = []
    all_parent_members: dict[str, list[dict[str, Any]]] = defaultdict(list)
    pre_filter_unknown_count = 0
    detail_verification_audit: list[dict[str, Any]] = []

    for rank_idx, page_num, p in combined:
        asin = clean_text(p.get("asin"))
        ex_code, ex_reason = classify_category_exclusion(p, profile=profile)
        k_entry = keepa_map.get(asin)
        k_parent = clean_text(k_entry.get("parent")) if k_entry else ""
        k_count = to_int(k_entry.get("count")) if k_entry and to_int(k_entry.get("count")) not in (None, 0) else None
        sif_info = sif_identity.get(asin)

        if k_parent:
            resolved_parent = k_parent
            identity_source = "keepa_parent"
            identity_status = "resolved"
        elif sif_info and sif_info.get("isParentAsin") is True:
            resolved_parent = asin
            identity_source = "sif_self_parent"
            identity_status = "resolved"
        elif sif_info and sif_info.get("isParentAsin") is False:
            resolved_parent = ""
            identity_source = "sif_non_parent_missing_parent"
            identity_status = "unresolved"
        else:
            resolved_parent = ""
            identity_source = "keepa_null_no_followup" if k_entry is not None else "no_keepa_record"
            identity_status = "unresolved"

        d_rec = detail_verification_map.get(asin)
        if ex_code is None:
            tinfo = classify_track(p, d_rec, profile=profile)
        else:
            tinfo = {
                "track_id": "",
                "track_name": "",
                "track_evidence": "",
                "track_classification_source": "",
                "track_title_only": "",
                "detail_evidence_snippet": "",
                "detail_request_id": "",
                "detail_spec_conflict": "",
            }

        c_info = child_sales_map.get(asin) or {}
        pack_size = parse_pack_size(p.get("title"), p.get("sku"))
        rec = {
            "raw_rank": rank_idx,
            "source_page": page_num,
            "asin": asin,
            "parent_asin": resolved_parent,
            "identity_source": identity_source,
            "identity_status": identity_status,
            "category_exclusion_code": ex_code,
            "category_exclusion_reason": ex_reason,
            "track_id": tinfo["track_id"],
            "track_name": tinfo["track_name"],
            "track_evidence": tinfo["track_evidence"],
            "track_classification_source": tinfo["track_classification_source"],
            "track_title_only": tinfo["track_title_only"],
            "detail_evidence_snippet": tinfo["detail_evidence_snippet"],
            "detail_request_id": tinfo["detail_request_id"],
            "detail_spec_conflict": tinfo["detail_spec_conflict"],
            "price_usd": to_float(p.get("price")),
            "price_bin": classify_price_bin(p.get("price")),
            "rating": to_float(p.get("rating")),
            "rating_bin": classify_star_bin(p.get("rating")),
            "ratings_count": to_int(p.get("ratings")),
            "review_bin": classify_review_bin(p.get("ratings")),
            "pack_size": pack_size,
            "pack_size_bin": classify_pack_size_bin(pack_size),
            "parent_level_monthly_sales_units": to_int(p.get("monthlySalesUnits")),
            "parent_level_monthly_sales_revenue": to_float(p.get("monthlySalesRevenue")),
            "child_variant_30d_units": c_info.get("child_variant_30d_units"),
            "child_sales_source": c_info.get("source", ""),
            "keepa_monthly_sold_lower_bound": k_count,
            "brand": clean_text(p.get("brand")),
            "seller_name_raw": clean_text(p.get("sellerName")),
            "node_leaf": clean_text(p.get("nodeLabelPath")).split(":")[-1].strip() if p.get("nodeLabelPath") else "",
            "bsr": to_int(p.get("bsr")),
            "available_date": clean_text(p.get("availableDateString")),
            "fulfillment": clean_text(p.get("fulfillment")),
            "sku": clean_text(p.get("sku")),
            "image_url": clean_text(p.get("imageUrl")),
            "asin_url": clean_text(p.get("asinUrl")) or f"https://www.amazon.com/dp/{asin}",
            "title": clean_text(p.get("title")),
            "raw_product": p,
        }
        rec["anomaly_flags"] = detect_row_anomalies(rec)
        rec["anomaly_flags_str"] = "; ".join(rec["anomaly_flags"])
        staged.append(rec)

        if d_rec is not None:
            detail_verification_audit.append(
                {
                    "asin": asin,
                    "raw_rank": rank_idx,
                    "brand": rec["brand"],
                    "snapshot_price_usd": rec["price_usd"],
                    "detail_price_usd": d_rec.get("price"),
                    "snapshot_title": rec["title"],
                    "detail_title": d_rec.get("title"),
                    "track_title_only": tinfo["track_title_only"],
                    "track_title_only_name": TRACK_NAME_BY_ID.get(tinfo["track_title_only"], tinfo["track_title_only"]),
                    "final_track_id": tinfo["track_id"],
                    "final_track_name": tinfo["track_name"],
                    "classification_source": tinfo["track_classification_source"],
                    "raw_bullet_evidence": tinfo["detail_evidence_snippet"],
                    "spec_conflict": tinfo["detail_spec_conflict"],
                    "request_id": tinfo["detail_request_id"],
                }
            )
        if identity_status == "resolved":
            all_parent_members[resolved_parent].append(rec)
        else:
            pre_filter_unknown_count += 1

    pre_filter_group_sizes = dict(sorted(Counter(len(v) for v in all_parent_members.values()).items()))
    identity_source_counts = dict(Counter(r["identity_source"] for r in staged))
    keepa_covered_count = sum(1 for r in staged if r["asin"] in keepa_map)
    pre_filter_identity_control = {
        "total_rows": len(staged),
        "keepa_covered_rows": keepa_covered_count,
        "group_size_histogram": {str(k): v for k, v in pre_filter_group_sizes.items()},
        "unknown_parent_rows": pre_filter_unknown_count,
        "resolved_distinct_parents": len(all_parent_members),
        "identity_source_counts": identity_source_counts,
        "reverse_parent_checked_count": len(parent_reverse_variations),
        "sif_checked_count": len(sif_identity),
    }

    admitted_top_n: list[dict[str, Any]] = []
    eligible_beyond: list[dict[str, Any]] = []
    conflict_groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    audit_rows: list[dict[str, Any]] = []
    top100_47col: list[dict[str, Any]] = []

    eligible_seq = 0
    for rec in staged:
        parent = rec["parent_asin"]
        if rec["category_exclusion_code"] is not None:
            disposition = rec["category_exclusion_code"]
            reason = rec["category_exclusion_reason"]
            group_size = len(all_parent_members[parent]) if parent else 0
            frozen_rank: Any = ""
        elif rec["identity_status"] != "resolved":
            disposition = "excluded_unresolved_parent"
            if rec["identity_source"] == "sif_non_parent_missing_parent":
                reason = message("keepa_returned_no_parent_and_sif_confirmed_this")
            else:
                reason = message("keepa_returned_no_parent_and_sif_did_not")
            group_size = 0
            frozen_rank = ""
        else:
            members = all_parent_members[parent]
            group_size = len(members)
            if group_size > 1:
                disposition = "excluded_duplicate_parent_conflict"
                sibling_asins = ",".join(m["asin"] for m in members)
                reason = (
                    message("keepa_parent_appears_in_candidate_rows_conflicting_sellersprite", parent, group_size, sibling_asins)
                )
                frozen_rank = ""
                conflict_groups[parent].append(rec)
            else:
                eligible_seq += 1
                if len(admitted_top_n) < top_n:
                    disposition = "admitted_top100"
                    reason = message("in_category_with_a_verified_unique_parent_included", rec['identity_source'], top_n)
                    frozen_rank = eligible_seq
                    rec["frozen_top100_rank"] = eligible_seq
                    admitted_top_n.append(rec)
                    top100_47col.append(build_47col_row(eligible_seq, rec["raw_product"], parent))
                else:
                    disposition = "eligible_beyond_top100"
                    reason = message("eligible_with_a_unique_parent_rank_below_the", eligible_seq, top_n)
                    frozen_rank = ""
                    rec["eligible_rank"] = eligible_seq
                    eligible_beyond.append(rec)

        rec["disposition"] = disposition
        rec["disposition_zh"] = DISPOSITION_LABELS_ZH[disposition]
        rec["exclusion_reason"] = reason
        rec["parent_group_count"] = group_size
        rec["frozen_top100_rank_str"] = str(frozen_rank)
        rec["included_in_parent_additive_total"] = disposition == "admitted_top100"
        audit_rows.append(rec)

    frozen_n = len(admitted_top_n)
    undercoverage = max(0, top_n - frozen_n)

    parent_units_total = sum(r["parent_level_monthly_sales_units"] or 0 for r in admitted_top_n)
    parent_revenue_total = round(
        sum(r["parent_level_monthly_sales_revenue"] or 0.0 for r in admitted_top_n), 2
    )
    fba_count = sum(1 for r in admitted_top_n if r["fulfillment"].upper() == "FBA")
    distinct_brands = sorted({r["brand"] for r in admitted_top_n if r["brand"]})
    prices_valid = sorted(r["price_usd"] for r in admitted_top_n if r["price_usd"] is not None and r["price_usd"] > 0)
    ratings_valid = [r["rating"] for r in admitted_top_n if r["rating"] is not None and r["rating"] > 0]
    reviews_valid = [r["ratings_count"] for r in admitted_top_n if r["ratings_count"] is not None and r["ratings_count"] >= 0]

    def median(vals: list[float]) -> float | None:
        if not vals:
            return None
        s = sorted(vals)
        mid = len(s) // 2
        if len(s) % 2 == 1:
            return round(s[mid], 2)
        return round((s[mid - 1] + s[mid]) / 2.0, 2)

    # Brand concentration separately by revenue and by units + explicit reconciliation!
    brand_rev: dict[str, float] = defaultdict(float)
    brand_units: dict[str, int] = defaultdict(int)
    brand_count: Counter[str] = Counter()
    for r in admitted_top_n:
        b = r["brand"] or message("brand_unspecified_2")
        brand_rev[b] += r["parent_level_monthly_sales_revenue"] or 0.0
        brand_units[b] += r["parent_level_monthly_sales_units"] or 0
        brand_count[b] += 1

    brands_by_rev = sorted(brand_rev.items(), key=lambda kv: (-kv[1], kv[0]))
    brands_by_units = sorted(brand_units.items(), key=lambda kv: (-kv[1], kv[0]))
    unit_rank_map = {b: idx for idx, (b, _) in enumerate(brands_by_units, 1)}

    def cr_pct(ordered: list[tuple[str, float]], k: int, denom: float) -> float:
        if denom <= 0:
            return 0.0
        return round(sum(v for _, v in ordered[:k]) / denom * 100.0, 2)

    brand_top10_rows = []
    for idx, (b, rev_val) in enumerate(brands_by_rev[:10], 1):
        u_val = brand_units[b]
        rev_share = round(rev_val / parent_revenue_total * 100.0, 2) if parent_revenue_total else 0.0
        u_share = round(u_val / parent_units_total * 100.0, 2) if parent_units_total else 0.0
        brand_top10_rows.append(
            {
                "rank": idx,
                "units_rank": unit_rank_map[b],
                "brand": b,
                "listing_count": brand_count[b],
                "parent_revenue_usd": round(rev_val, 2),
                "revenue_share_pct": rev_share,
                "parent_units": u_val,
                "units_share_pct": u_share,
                "share_gap_pp": round(rev_share - u_share, 2),
            }
        )

    rev_top5_set = [b for b, _ in brands_by_rev[:5]]
    unit_top5_set = [b for b, _ in brands_by_units[:5]]
    rev_top10_set = [b for b, _ in brands_by_rev[:10]]
    unit_top10_set = [b for b, _ in brands_by_units[:10]]
    cr_reconciliation = {
        "rev_top5_table_units_share_sum_pct": round(
            sum(brand_units[b] for b in rev_top5_set) / parent_units_total * 100.0, 2
        )
        if parent_units_total
        else 0.0,
        "rev_top10_table_units_share_sum_pct": round(
            sum(brand_units[b] for b in rev_top10_set) / parent_units_total * 100.0, 2
        )
        if parent_units_total
        else 0.0,
        "unit_only_in_top5": [b for b in unit_top5_set if b not in rev_top5_set],
        "rev_only_in_top5": [b for b in rev_top5_set if b not in unit_top5_set],
        "unit_only_in_top10": [
            {"brand": b, "units": brand_units[b], "units_share_pct": round(brand_units[b] / parent_units_total * 100.0, 2)}
            for b in unit_top10_set
            if b not in rev_top10_set
        ],
        "rev_only_in_top10": [b for b in rev_top10_set if b not in unit_top10_set],
    }

    # Track summary + Unknown guardrail audit
    track_frozen_groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    track_beyond_groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in admitted_top_n:
        track_frozen_groups[r["track_id"]].append(r)
    for r in eligible_beyond:
        track_beyond_groups[r["track_id"]].append(r)

    track_summary: list[dict[str, Any]] = []
    for tid, tname, tshort, tdef in active_tracks:
        items = track_frozen_groups.get(tid, [])
        beyond_items = track_beyond_groups.get(tid, [])
        t_units = sum(x["parent_level_monthly_sales_units"] or 0 for x in items)
        t_rev = round(sum(x["parent_level_monthly_sales_revenue"] or 0.0 for x in items), 2)
        t_prices = [x["price_usd"] for x in items if x["price_usd"] is not None and x["price_usd"] > 0]
        track_summary.append(
            {
                "track_id": tid,
                "track_name": tname,
                "track_short_name": tshort,
                "definition": tdef,
                "frozen_count": len(items),
                "frozen_count_share_pct": round(len(items) / frozen_n * 100.0, 2) if frozen_n else 0.0,
                "frozen_parent_units": t_units,
                "frozen_units_share_pct": round(t_units / parent_units_total * 100.0, 2) if parent_units_total else 0.0,
                "frozen_parent_revenue_usd": t_rev,
                "frozen_revenue_share_pct": round(t_rev / parent_revenue_total * 100.0, 2) if parent_revenue_total else 0.0,
                "price_min": round(min(t_prices), 2) if t_prices else None,
                "price_max": round(max(t_prices), 2) if t_prices else None,
                "price_median": median(t_prices),
                "eligible_beyond_top100_count": len(beyond_items),
            }
        )

    unknown_items = track_frozen_groups.get("unknown", [])
    unknown_rev = round(sum(x["parent_level_monthly_sales_revenue"] or 0.0 for x in unknown_items), 2)
    unknown_rev_pct = round(unknown_rev / parent_revenue_total * 100.0, 2) if parent_revenue_total else 0.0
    unknown_top20 = [
        {
            "frozen_rank": x["frozen_top100_rank"],
            "asin": x["asin"],
            "brand": x["brand"],
            "price_usd": x["price_usd"],
            "revenue_usd": x["parent_level_monthly_sales_revenue"],
            "revenue_share_pct": round((x["parent_level_monthly_sales_revenue"] or 0.0) / parent_revenue_total * 100.0, 2)
            if parent_revenue_total
            else 0.0,
        }
        for x in unknown_items
        if (x.get("frozen_top100_rank") or 9999) <= 20
    ]
    unknown_high_ticket = [
        {"frozen_rank": x["frozen_top100_rank"], "asin": x["asin"], "brand": x["brand"], "price_usd": x["price_usd"]}
        for x in unknown_items
        if (x.get("price_usd") or 0.0) >= 40.0
    ]
    unknown_audit = {
        "count": len(unknown_items),
        "revenue_usd": unknown_rev,
        "revenue_share_pct": unknown_rev_pct,
        "top20_unknown": unknown_top20,
        "high_ticket_unknown_count": len(unknown_high_ticket),
        "high_ticket_unknown": unknown_high_ticket,
        "needs_detail_verification_warning": bool(unknown_top20) or unknown_rev_pct > 5.0,
    }

    # Conflict groups + Sensitivity bounds (strictly separated from parent_level_metrics!)
    conflict_group_rows: list[dict[str, Any]] = []
    conflict_child_units_observed_sum = 0
    conflict_child_observed_rows = 0
    single_rep_units = 0
    single_rep_rev = 0.0
    conflict_track_counts: Counter[str] = Counter()
    conflict_brands: list[str] = []

    for parent_asin, members in sorted(
        conflict_groups.items(), key=lambda kv: min(m["raw_rank"] for m in kv[1])
    ):
        members_sorted = sorted(members, key=lambda m: m["raw_rank"])
        top_rep = members_sorted[0]
        single_rep_units += top_rep["parent_level_monthly_sales_units"] or 0
        single_rep_rev += top_rep["parent_level_monthly_sales_revenue"] or 0.0
        if top_rep.get("track_name"):
            conflict_track_counts[top_rep["track_name"]] += 1
        if top_rep.get("brand") and top_rep["brand"] not in conflict_brands:
            conflict_brands.append(top_rep["brand"])

        observed_children = [m for m in members_sorted if m["child_variant_30d_units"] is not None]
        child_sum = sum(m["child_variant_30d_units"] for m in observed_children) if observed_children else None
        if observed_children:
            conflict_child_units_observed_sum += child_sum or 0
            conflict_child_observed_rows += len(observed_children)
        rev_list = parent_reverse_variations.get(parent_asin, [])
        in_rev = [m["asin"] for m in members_sorted if m["asin"] in rev_list]
        conflict_group_rows.append(
            {
                "parent_asin": parent_asin,
                "brand": top_rep["brand"],
                "track_name": top_rep.get("track_name") or "",
                "candidate_count": len(members_sorted),
                "top_rep_raw_rank": top_rep["raw_rank"],
                "top_rep_units": top_rep["parent_level_monthly_sales_units"],
                "top_rep_revenue_usd": top_rep["parent_level_monthly_sales_revenue"],
                "members": [
                    {
                        "raw_rank": m["raw_rank"],
                        "asin": m["asin"],
                        "price_usd": m["price_usd"],
                        "parent_level_monthly_sales_units": m["parent_level_monthly_sales_units"],
                        "child_variant_30d_units": m["child_variant_30d_units"],
                        "child_sales_source": m["child_sales_source"],
                        "keepa_monthly_sold_lower_bound": m["keepa_monthly_sold_lower_bound"],
                    }
                    for m in members_sorted
                ],
                "keepa_reverse_variations_count": len(rev_list),
                "members_in_keepa_reverse_list": in_rev,
                "observed_child_units_sum": child_sum,
                "observed_child_coverage": f"{len(observed_children)}/{len(members_sorted)}",
            }
        )

    conflict_sensitivity = {
        "note": message("sensitivity_estimate_only_retaining_the_highest_ranked_observation"),
        "excluded_conflict_families": len(conflict_group_rows),
        "single_rep_units_sum": single_rep_units,
        "single_rep_revenue_usd": round(single_rep_rev, 2),
        "single_rep_units_pct_of_frozen": round(single_rep_units / parent_units_total * 100.0, 2)
        if parent_units_total
        else 0.0,
        "affected_brands": conflict_brands,
        "affected_tracks": dict(conflict_track_counts.most_common()),
    }

    top100_with_child_sales = [r for r in admitted_top_n if r["child_variant_30d_units"] is not None]
    top100_child_units_observed_sum = sum(r["child_variant_30d_units"] for r in top100_with_child_sales)

    # Anomalies summary on frozen TOP100
    anomalies: list[dict[str, Any]] = []
    for r in admitted_top_n:
        if r["anomaly_flags"]:
            anomalies.append(
                {
                    "frozen_rank": r["frozen_top100_rank"],
                    "asin": r["asin"],
                    "brand": r["brand"],
                    "price_usd": r["price_usd"],
                    "units": r["parent_level_monthly_sales_units"],
                    "revenue_usd": r["parent_level_monthly_sales_revenue"],
                    "bsr": r["bsr"],
                    "rating": r["rating"],
                    "ratings_count": r["ratings_count"],
                    "flags": r["anomaly_flags"],
                }
            )

    # Supplemental external rows
    supplemental_rows: list[dict[str, Any]] = []
    for entry in evidence["supplemental_items"]:
        p = entry["product"]
        asin = clean_text(p.get("asin"))
        tinfo = classify_track(p, detail_verification_map.get(asin), profile=profile)
        supplemental_rows.append(
            {
                "source_file": entry["source_file"],
                "call_id": entry["call_id"],
                "query_keyword": entry["query_keyword"],
                "query_rank": entry["query_rank"],
                "asin": asin,
                "in_primary_pool": asin in seen_asins,
                "excluded_from_frozen_stats": True,
                "track_id": tinfo["track_id"],
                "track_name": tinfo["track_name"],
                "track_evidence": tinfo["track_evidence"],
                "brand": clean_text(p.get("brand")),
                "price_usd": to_float(p.get("price")),
                "rating": to_float(p.get("rating")),
                "ratings_count": to_int(p.get("ratings")),
                "bsr": to_int(p.get("bsr")),
                "parent_level_monthly_sales_units": to_int(p.get("monthlySalesUnits")),
                "parent_level_monthly_sales_revenue": to_float(p.get("monthlySalesRevenue")),
                "available_date": clean_text(p.get("availableDateString")),
                "image_url": clean_text(p.get("imageUrl")),
                "asin_url": clean_text(p.get("asinUrl")) or f"https://www.amazon.com/dp/{asin}",
                "title": clean_text(p.get("title")),
            }
        )

    # Representative product cards across active tracks
    cards: list[dict[str, Any]] = []
    for tid, tname, _, _ in active_tracks:
        if tid == "unknown":
            continue
        in_top = track_frozen_groups.get(tid, [])
        in_beyond = track_beyond_groups.get(tid, [])

        chosen: list[tuple[dict[str, Any], str]] = []
        if tid == "cordless_rechargeable_pump_kit":
            chosen = [(x, message("main_sample")) for x in in_top[:3]]
        elif tid == "premium_integrated_system":
            top_sorted = sorted(
                in_top,
                key=lambda x: (0 if (x["price_usd"] or 0) >= 70.0 else 1, x.get("frozen_top100_rank") or 9999),
            )
            chosen = [(x, message("main_sample")) for x in top_sorted[:2]]
            builtin_beyond = [x for x in in_beyond if re.search(r"built[\s-]*in\s+pump", x["title"], re.I)]
            if builtin_beyond:
                chosen.append((builtin_beyond[0], message("eligible_outside_the_main_sample")))
            ext_prem = [
                s
                for s in supplemental_rows
                if s["track_id"] == "premium_integrated_system" and not s["in_primary_pool"] and (s["price_usd"] or 0) >= 100
            ]
            if ext_prem:
                chosen.append((ext_prem[0], message("supplemental_premium_comparison_excluded_from_totals")))
        elif tid == "hanging_garment":
            if in_top:
                chosen = [(x, message("main_sample")) for x in in_top[:2]]
            else:
                ext_hang = [s for s in supplemental_rows if s["track_id"] == "hanging_garment" and not s["in_primary_pool"]]
                picked: list[dict[str, Any]] = []
                seen_brands: set[str] = set()
                for s in ext_hang:
                    b = (s["brand"] or "").lower()
                    if b not in seen_brands:
                        picked.append(s)
                        seen_brands.add(b)
                    if len(picked) >= 2:
                        break
                if len(picked) < 2:
                    for s in ext_hang:
                        if s not in picked:
                            picked.append(s)
                        if len(picked) >= 2:
                            break
                chosen = [(s, message("supplemental_example_no_main_sample_listings_in_this")) for s in picked]
        elif tid == "dirty_clothes_separation":
            if in_top:
                chosen = [(x, message("main_sample")) for x in in_top[:2]]
            elif in_beyond:
                chosen = [(x, message("eligible_outside_the_main_sample")) for x in in_beyond[:2]]
        else:
            chosen = [(x, message("main_sample")) for x in in_top[:2]]

        for item, cohort_badge in chosen:
            raw_p = item.get("raw_product") or {}
            cards.append(
                {
                    "track_id": tid,
                    "track_name": tname,
                    "cohort_badge": cohort_badge,
                    "in_frozen_top100": cohort_badge == "主榜商品",
                    "frozen_top100_rank": item.get("frozen_top100_rank"),
                    "raw_rank": item.get("raw_rank"),
                    "asin": item["asin"],
                    "parent_asin": item.get("parent_asin") or "",
                    "brand": item["brand"],
                    "title": item["title"],
                    "price_usd": item["price_usd"],
                    "pack_size": item.get("pack_size") or parse_pack_size(item["title"]),
                    "fba_fee": to_float(raw_p.get("fba")),
                    "platform_gross_margin_pct": to_float(raw_p.get("profit")),
                    "rating": item["rating"],
                    "ratings_count": item["ratings_count"],
                    "bsr": item["bsr"],
                    "parent_level_monthly_sales_units": item["parent_level_monthly_sales_units"],
                    "parent_level_monthly_sales_revenue": item["parent_level_monthly_sales_revenue"],
                    "available_date": item["available_date"],
                    "image_url": item["image_url"],
                    "asin_url": item["asin_url"],
                    "track_evidence": item["track_evidence"],
                }
            )

    disposition_counts = Counter(r["disposition"] for r in audit_rows)
    price_dist = compute_distribution(admitted_top_n, "price_bin", PRICE_BINS)
    star_dist = compute_distribution(admitted_top_n, "rating_bin", STAR_BINS)
    review_dist = compute_distribution(admitted_top_n, "review_bin", REVIEW_BINS)
    pack_size_dist = compute_distribution(admitted_top_n, "pack_size_bin", PACK_SIZE_BINS)
    price_band_detail = compute_price_band_detail(admitted_top_n)
    supply_profile = compute_supply_profile(admitted_top_n, eff_collection_date)
    benchmark_pair = select_benchmark_pair(admitted_top_n)

    snapshot_months = sorted(
        {clean_text(r["raw_product"].get("dataSnapshotMonth")) for r in admitted_top_n if r["raw_product"].get("dataSnapshotMonth")}
    )

    marketplace = (
        clean_text(evidence.get("provenance", {}).get("marketplace"))
        or clean_text((evidence["provenance"]["page1"].get("arguments") or {}).get("body", {}).get("marketplace"))
        or "US"
    ).upper()

    metrics = {
        "schema_version": "first-batch-v2",
        "category_profile": profile,
        "category_label": clean_text(evidence.get("category_label") or primary_kw or message("amazon_product_research")),
        "marketplace": marketplace,
        "primary_keyword": primary_kw,
        "collection_date": eff_collection_date,
        "snapshot_months": snapshot_months,
        "target_top_n": top_n,
        "frozen_sample_size": frozen_n,
        "undercoverage_count": undercoverage,
        "primary_pool_count": len(audit_rows),
        "pre_filter_identity_control": pre_filter_identity_control,
        "eligible_conflict_free_total": eligible_seq,
        "disposition_counts": dict(disposition_counts),
        "parent_level_metrics": {
            "basis": (
                "SellerSprite monthlySalesUnits / monthlySalesRevenue summed over single conflict-free "
                "listing observations (one observed ASIN per resolved parent family); NOT proven family-wide total sales"
            ),
            "denominator_n": frozen_n,
            "total_units": parent_units_total,
            "total_revenue_usd": parent_revenue_total,
            "distinct_brands": len(distinct_brands),
            "fba_count": fba_count,
            "fba_share_pct": round(fba_count / frozen_n * 100.0, 2) if frozen_n else 0.0,
            "price_min": round(min(prices_valid), 2) if prices_valid else None,
            "price_max": round(max(prices_valid), 2) if prices_valid else None,
            "price_median": median(prices_valid),
            "price_mean": round(sum(prices_valid) / len(prices_valid), 2) if prices_valid else None,
            "avg_rating": round(sum(ratings_valid) / len(ratings_valid), 2) if ratings_valid else None,
            "avg_reviews": round(sum(reviews_valid) / len(reviews_valid), 1) if reviews_valid else None,
            "top10_avg_rating": round(
                sum(r["rating"] for r in admitted_top_n[:10] if r["rating"] is not None)
                / max(1, sum(1 for r in admitted_top_n[:10] if r["rating"] is not None)),
                2,
            ),
            "top10_avg_reviews": round(
                sum(r["ratings_count"] for r in admitted_top_n[:10] if r["ratings_count"] is not None)
                / max(1, sum(1 for r in admitted_top_n[:10] if r["ratings_count"] is not None)),
                1,
            ),
            "brand_cr5_revenue_pct": cr_pct(brands_by_rev, 5, parent_revenue_total),
            "brand_cr10_revenue_pct": cr_pct(brands_by_rev, 10, parent_revenue_total),
            "brand_cr5_units_pct": cr_pct(brands_by_units, 5, float(parent_units_total)),
            "brand_cr10_units_pct": cr_pct(brands_by_units, 10, float(parent_units_total)),
            "brand_top10": brand_top10_rows,
            "cr_reconciliation": cr_reconciliation,
        },
        "child_level_metrics": {
            "basis": "SellerSprite showVariation=Y variant30DayUnits only; strictly NEVER added to parent_level_metrics",
            "conflict_groups_count": len(conflict_group_rows),
            "conflict_member_rows_total": sum(g["candidate_count"] for g in conflict_group_rows),
            "conflict_observed_child_rows": conflict_child_observed_rows,
            "conflict_observed_child_units_sum": (
                conflict_child_units_observed_sum if conflict_child_observed_rows > 0 else None
            ),
            "conflict_groups": conflict_group_rows,
            "conflict_sensitivity": conflict_sensitivity,
            "frozen_top100_observed_child_rows": len(top100_with_child_sales),
            "frozen_top100_observed_child_units_sum": (
                top100_child_units_observed_sum if top100_with_child_sales else None
            ),
        },
        "tracks": track_summary,
        "unknown_audit": unknown_audit,
        "anomalies": anomalies,
        "benchmark_pair": benchmark_pair,
        "supply_profile": supply_profile,
        "detail_verification_audit": detail_verification_audit,
        "distributions": {
            "price_bins": price_dist,
            "star_bins": star_dist,
            "review_bins": review_dist,
            "pack_size_bins": pack_size_dist,
            "price_band_detail": price_band_detail,
        },
        "representative_cards": cards,
        "supplemental_external_count": len(supplemental_rows),
        "provenance": evidence["provenance"],
    }

    stage2_inputs = dict(evidence.get("stage2_inputs") or {})
    if assumptions_override is not None:
        stage2_inputs["merchant_assumptions"] = assumptions_override
    has_any_stage2 = bool(
        stage2_inputs.get("merchant_assumptions")
        or stage2_inputs.get("supplier_quotes_files")
        or stage2_inputs.get("negative_reviews_files")
        or stage2_inputs.get("keyword_competition_files")
        or stage2_inputs.get("compliance_checks_files")
        or stage2_inputs.get("social_feedback_files")
    )
    decisions_out: dict[str, Any] | None = None
    if report_mode == "full" or (report_mode == "auto" and has_any_stage2):
        import merchant_decisions as md_mod

        decisions_out = md_mod.build_merchant_decisions(
            metrics,
            top100_47col,
            stage2_inputs,
            explicit_target_asins=target_asins,
            explicit_contrast_asin=contrast_asin,
        )
        metrics["report_mode"] = "full"
    else:
        metrics["report_mode"] = "first-batch"

    out_payload: dict[str, Any] = {
        "top100_47col": top100_47col,
        "audit_rows": audit_rows,
        "supplemental_rows": supplemental_rows,
        "metrics": metrics,
    }
    if decisions_out is not None:
        out_payload["merchant_decisions"] = decisions_out
    return out_payload


def fmt_int(v: int | None) -> str:
    return "—" if v is None else tr("integer", v)


def fmt_usd(v: float | None) -> str:
    return "—" if v is None else tr("market_price", v)


def fmt_usd0(v: float | None) -> str:
    return "—" if v is None else tr("market_revenue", v)


def fmt_pct(v: float | None) -> str:
    return "—" if v is None else tr("percentage", v)


def card_image_ref(card: dict[str, Any], image_mode: str, assets_dir: Path | None) -> str:
    asin = card["asin"]
    if image_mode == "local-assets" and assets_dir is not None:
        for ext in ("jpg", "jpeg", "png", "webp"):
            if (assets_dir / f"{asin}.{ext}").exists():
                return f"assets/{asin}.{ext}"
    url = card["image_url"]
    return url if url.startswith("https://") else ""


def render_product_cards_md(
    metrics: dict[str, Any],
    *,
    image_mode: str = "https",
    assets_dir: Path | None = None,
    heading_prefix: str = "5",
) -> str:
    market_name = display(MARKETPLACE_LABELS_ZH.get(metrics["marketplace"], metrics["marketplace"]))
    lines: list[str] = [
        tr("representative_products_on_amazon", market_name, metrics['category_label']),
        "",
        tr("marketplace_search_snapshot_collected_products_analyzed", market_name, metrics['primary_keyword'], ', '.join(metrics['snapshot_months']), metrics['collection_date'], metrics['frozen_sample_size']),
        tr("reserve_and_supplemental_listings_illustrate_product_design_and"),
        "",
    ]
    by_track: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for c in metrics["representative_cards"]:
        by_track[c["track_id"]].append(c)

    track_meta_by_id = {t["track_id"]: t for t in metrics["tracks"]}
    supp_queries = metrics.get("provenance", {}).get("supplemental_queries") or []
    zero_supp_queries = [sq for sq in supp_queries if sq.get("returned_count") == 0]
    pool_n = metrics["primary_pool_count"]
    frozen_n = metrics["frozen_sample_size"]
    kw_label = metrics["primary_keyword"] or tr("primary_search_term")

    non_unknown_tracks = [t for t in metrics["tracks"] if t["track_id"] != "unknown"]
    for idx, tmeta in enumerate(non_unknown_tracks, 1):
        tid = tmeta["track_id"]
        tname = tmeta["track_name"]
        tdef = tmeta["definition"]
        lines.append(f"## {heading_prefix}.{idx} {tname}")
        lines.append("")
        lines.append(
            tr("segment_products_representing_of_the_sample_and_of", tmeta['frozen_count'], fmt_pct(tmeta['frozen_count_share_pct']), fmt_pct(tmeta['frozen_revenue_share_pct']), tdef)
        )
        cards = by_track.get(tid, [])
        f_cnt = tmeta.get("frozen_count", 0)
        b_cnt = tmeta.get("eligible_beyond_top100_count", 0)
        ext_cards = [c for c in cards if not c["in_frozen_top100"] and not c.get("raw_rank")]
        beyond_cards = [c for c in cards if not c["in_frozen_top100"] and c.get("raw_rank")]

        if f_cnt == 0 and b_cnt == 0 and ext_cards:
            supp_cnt = metrics.get("supplemental_external_count", 0)
            lines.append(
                tr("coverage_search_found_candidates_and_0_in_this", kw_label, pool_n, supp_cnt)
            )
        elif f_cnt == 0 and b_cnt > 0:
            beyond_desc = tr("list_separator").join(tr("original_rank", c['asin'], c['raw_rank']) for c in beyond_cards)
            lines.append(
                tr("coverage_0_of_the_top_products_are_in", frozen_n, b_cnt, beyond_desc)
            )
        elif tid == "digital_high_pressure_pump" and zero_supp_queries:
            z_desc = tr("list_separator").join(f"`{sq['keyword']}`" for sq in zero_supp_queries)
            lines.append(tr("supplemental_searches_for_returned_0_results_the_examples", z_desc))
        lines.append("")

        if not cards:
            lines.append(tr("no_representative_products_were_found_in_this_sample"))
            lines.append("")
            continue

        # Compare representatives side by side before the individual product cards.
        lines.extend(
            [
                tr("asin_brand_price_pack_size_monthly_units_revenue"),
                "|---|---|---|---|---|---|",
            ]
        )
        for c in cards:
            pack_txt = tr("pcs", c['pack_size']) if c.get("pack_size") else tr("unspecified")
            fba_txt = tr("price_two_decimals", c['fba_fee']) if c.get("fba_fee") is not None else "—"
            pos_txt = (
                f"TOP{frozen_n} #{c['frozen_top100_rank']}"
                if c["in_frozen_top100"]
                else c["cohort_badge"]
            )
            lines.append(
                tr("card_comparison_row", c['asin'], c['asin_url'], c['brand'] or tr("unspecified"), fmt_usd(c['price_usd']), pack_txt, fmt_int(c['parent_level_monthly_sales_units']), fmt_usd0(c['parent_level_monthly_sales_revenue']), c['rating'] or '—', fmt_int(c['ratings_count']), fba_txt, c['available_date'] or '—', pos_txt)
            )
        lines.append("")

        # Concise visual cards WITHOUT redundant raw image URL text dumps
        for c in cards:
            img_ref = card_image_ref(c, image_mode, assets_dir)
            lines.append(tr("product_card_heading", c['asin'], c['asin_url'], c['brand'] or tr("brand_unspecified"), c['cohort_badge']))
            lines.append("")
            if img_ref:
                lines.append(f"![{c['asin']} {c['brand']}]({img_ref})")
                lines.append("")
            lines.append(tr("title", c['title']))
            margin_txt = tr("percentage_one_decimal", c['platform_gross_margin_pct']) if c.get("platform_gross_margin_pct") is not None else "—"
            lines.append(
                tr("listing_details_parent_asin_category_bsr_gross_margin", c['parent_asin'] or tr("unverified"), fmt_int(c['bsr']), margin_txt)
            )
            lines.append(tr("classification_evidence", c['track_evidence']))
            lines.append("")
    return "\n".join(lines).strip() + "\n"


def render_tables_and_charts_md(metrics: dict[str, Any]) -> str:
    """Distribution tables shared by the standalone artifact and the full report."""
    pm = metrics["parent_level_metrics"]
    dists = metrics["distributions"]
    sp = metrics["supply_profile"]
    unk = metrics["unknown_audit"]
    frozen_n = metrics["frozen_sample_size"]
    reconc = pm["cr_reconciliation"]

    lines: list[str] = [
        tr("market_indicators_and_distributions"),
        "",
        tr("products_analyzed_each_verified_parent_contributes_one_observation", frozen_n, ', '.join(metrics['snapshot_months']), metrics['collection_date']),
        "",
        tr("3_1_brand_concentration_by_revenue_and_units"),
        "",
        tr("measure_cr5_cr10_total", frozen_n),
        "|---|---:|---:|---:|",
        tr("estimated_monthly_revenue_ranked_by_revenue", fmt_pct(pm['brand_cr5_revenue_pct']), fmt_pct(pm['brand_cr10_revenue_pct']), fmt_usd0(pm['total_revenue_usd'])),
        tr("estimated_monthly_units_ranked_separately_by_units_units", fmt_pct(pm['brand_cr5_units_pct']), fmt_pct(pm['brand_cr10_units_pct']), fmt_int(pm['total_units'])),
        "",
    ]

    # Explicit CR5/CR10 reconciliation note!
    u5_only = tr("list_separator").join(map(display, reconc["unit_only_in_top5"])) or tr("none")
    r5_only = tr("list_separator").join(map(display, reconc["rev_only_in_top5"])) or tr("none")
    u10_only = (
        tr("list_separator").join(tr("units", x['brand'], fmt_int(x['units']), fmt_pct(x['units_share_pct'])) for x in reconc["unit_only_in_top10"])
        or tr("none")
    )
    lines.append(
        tr("brands_are_ranked_independently_for_each_measure_the", fmt_pct(reconc['rev_top5_table_units_share_sum_pct']), fmt_pct(reconc['rev_top10_table_units_share_sum_pct']), r5_only, u5_only, u10_only)
    )
    lines.append("")
    lines.extend(
        [
            tr("rank_by_revenue_units_brand_parents_est_monthly"),
            "|---|---|---:|---:|---:|---:|",
        ]
    )
    for b in pm["brand_top10"]:
        gap_str = tr("pp", b['share_gap_pp'])
        lines.append(
            tr("brand_concentration_row", b['rank'], b['units_rank'], b['brand'], b['listing_count'], fmt_usd0(b['parent_revenue_usd']), fmt_pct(b['revenue_share_pct']), fmt_int(b['parent_units']), fmt_pct(b['units_share_pct']), gap_str)
        )
    lines.append("")

    # Track distribution and coverage warning
    lines.extend(
        [
            tr("3_2_product_segments_and_classification_gaps"),
            "",
            tr("the_table_covers_products_supplemental_search_results_are", frozen_n),
            "",
        ]
    )
    if unk["needs_detail_verification_warning"]:
        top20_txt = tr("list_separator").join(
            tr("of_revenue", x['frozen_rank'], x['asin'], x['brand'], fmt_pct(x['revenue_share_pct']))
            for x in unk["top20_unknown"]
        )
        lines.append(
            tr("classification_gap_products_representing_of_revenue_remain_unclassified", unk['count'], fmt_pct(unk['revenue_share_pct']))
            + (tr("including_top_20_listings", top20_txt) if top20_txt else "")
            + (tr("including_priced_at_40_or_more", unk['high_ticket_unknown_count']) if unk["high_ticket_unknown_count"] else "")
            + tr("until_their_product_details_are_checked_the_shares")
        )
        lines.append("")

    lines.extend(
        [
            tr("segment_products_share_unit_share_revenue_share_median"),
            "|---|---:|---:|---:|---|---:|",
        ]
    )
    for t in metrics["tracks"]:
        pr_range = (
            tr("median_price_and_range", fmt_usd(t['price_median']), fmt_usd0(t['price_min']), fmt_usd0(t['price_max']))
            if t["price_min"] is not None
            else "—"
        )
        lines.append(
            tr("segment_row", t['track_name'], t['frozen_count'], fmt_pct(t['frozen_count_share_pct']), fmt_pct(t['frozen_units_share_pct']), fmt_pct(t['frozen_revenue_share_pct']), pr_range, t['eligible_beyond_top100_count'])
        )
    lines.append("")

    # Price band distribution + insights
    p_dist = dists["price_bins"]
    p_detail = dists["price_band_detail"]
    s_dist = dists["star_bins"]
    r_dist = dists["review_bins"]
    pk_dist = dists["pack_size_bins"]

    lines.extend(
        [
            tr("4_1_price_bands_and_review_counts"),
            "",
            tr("of_products_have_prices_the_missing_prices_are", p_dist['valid_denominator'], p_dist['frozen_sample_size'], p_dist['missing_count']),
            "",
            tr("price_band_products_share_monthly_units_share_avg"),
            "|---|---:|---:|---:|---:|",
        ]
    )
    for row in p_detail["rows"]:
        lines.append(
            tr("price_band_row", row['price_bin'], row['count'], fmt_pct(row['share_pct']), fmt_int(row['parent_units_sum']), fmt_pct(row['parent_units_share_pct']), row['avg_rating'] if row['avg_rating'] is not None else '—', row['avg_reviews'] if row['avg_reviews'] is not None else '—')
        )
    lines.append("")

    # Star & review distributions
    lines.extend(
        [
            tr("4_2_ratings_and_review_counts"),
            "",
            tr("ratings_are_available_for_of_products_missing_review", s_dist['valid_denominator'], s_dist['frozen_sample_size'], s_dist['missing_count'], r_dist['valid_denominator'], r_dist['frozen_sample_size'], r_dist['missing_count']),
            "",
            tr("rating_band_interval_products_share_of_rated_products"),
            "|---|---|---:|---:|",
        ]
    )
    for row in s_dist["bins"]:
        lines.append(report_format("| {0} | `{1}` | {2} | {3} |", row['bin'], row['edge'], row['count'], fmt_pct(row['share_pct'])))
    lines.append("")
    lines.extend(
        [
            tr("review_count_interval_products_share_with_known_count"),
            "|---|---|---:|---:|",
        ]
    )
    for row in r_dist["bins"]:
        lines.append(report_format("| {0} | `{1}` | {2} | {3} |", row['bin'], row['edge'], row['count'], fmt_pct(row['share_pct'])))
    lines.append("")

    # Pack size + Supply profile + Newcomer Cases + Variation Matrix (zero upstream needed!)
    nation_summary = tr("list_separator").join(tr("value_and_count", k, v) for k, v in list(sp["seller_nation_counts"].items())[:5])
    node_summary = tr("list_separator").join(tr("value_and_count", k, v) for k, v in list(sp["bs_node_counts"].items())[:4])
    dim_summary = tr("list_separator").join(tr("value_and_count", k, v) for k, v in list(sp["dimension_type_counts"].items())[:4])
    vp = sp.get("variation_profile") or {}
    snap_txt = ", ".join(metrics.get("snapshot_months") or []) or tr("not_returned")
    lines.extend(
        [
            tr("4_3_pack_sizes_new_listings_variations_and"),
            "",
            tr("new_listings_as_of_listing_dates_available_for", sp['reference_date'], sp['dated_valid_count'], frozen_n, sp['new_6m_count'], fmt_pct(sp['new_6m_share_pct']), sp.get('new_6m_non_incumbent_count', 0), sp['new_12m_count'], fmt_pct(sp['new_12m_share_pct']), sp.get('new_12m_non_incumbent_count', 0)),
            tr("variations_the_top_10_average_variants_median_across", vp.get('top10_avg_variations') if vp.get('top10_avg_variations') is not None else '—', vp.get('top10_median_variations') if vp.get('top10_median_variations') is not None else '—', fmt_pct(vp.get('multi_var_share_pct')), fmt_pct(vp.get('single_sku_share_pct')), vp.get('strategy_hint') or tr("inspect_variations_on_the_top_10_listings")),
            tr("seasonality_the_figures_cover_one_month_check_12", snap_txt),
            tr("supply_fba_accounts_for_sellers_from_mainland_china", fmt_pct(pm['fba_share_pct']), sp['cn_hk_count'], fmt_pct(sp['cn_hk_share_pct']), nation_summary, dim_summary, fmt_usd(sp['fba_fee_median']), fmt_usd(sp['fba_fee_min']), fmt_usd(sp['fba_fee_max'])),
            tr("leading_amazon_category_nodes", node_summary),
            tr("pack_size_of_listings_specify_a_count_in", pk_dist['valid_denominator'], pk_dist['frozen_sample_size'], pk_dist['missing_count']),
            "",
            tr("pieces_per_pack_products_share_with_known_count"),
            "|---|---:|---:|",
        ]
    )
    for row in pk_dist["bins"]:
        lines.append(report_format("| {0} | {1} | {2} |", row['bin'], row['count'], fmt_pct(row['share_pct'])))
    lines.append("")

    nc_cases = sp.get("newcomer_cases") or []
    if nc_cases:
        nc_med_rev = fmt_int(int(round(sp["newcomer_median_reviews"]))) if sp.get("newcomer_median_reviews") is not None else "—"
        nc_med_price = fmt_usd(sp.get("newcomer_median_price"))
        lines.extend(
            [
                tr("leading_products_launched_in_the_past_12_months"),
                "",
                tr("these_recent_listings_rank_highly_by_monthly_revenue", nc_med_price, nc_med_rev),
                "",
                tr("rank_asin_brand_background_listed_age_price_monthly"),
                "|---:|---|---|---:|---:|---|",
            ]
        )
        for nc in nc_cases:
            anom_s = " ⚠️" if nc.get("has_anomaly") else ""
            lines.append(
                tr("new_listing_row", nc['rank'], nc['asin'], nc['asin_url'], nc['brand'], nc['brand_background'], nc['available_date'], nc['age_bucket'], fmt_usd(nc['price_usd']), fmt_int(nc['monthly_units']), fmt_usd0(nc['monthly_revenue_usd']), nc['rating'] or '—', fmt_int(nc['ratings_count']), fmt_int(nc['variation_num']), anom_s)
            )
        lines.append("")
    else:
        lines.extend(
            [
                tr("no_dated_listings_in_the_sample_launched_in"),
                "",
            ]
        )

    return "\n".join(lines).strip() + "\n"


def demote_headings(md_text: str) -> str:
    out: list[str] = []
    in_fence = False
    for line in md_text.splitlines():
        if line.strip().startswith("```"):
            in_fence = not in_fence
            out.append(line)
            continue
        if not in_fence and re.match(r"^#{1,5}\s+", line):
            out.append("#" + line)
        else:
            out.append(line)
    return "\n".join(out)


def format_anomaly_flag_zh(flag: str) -> str:
    if flag == "bsr_sales_divergence":
        return tr("bsr_and_unit_sales_diverge")
    if flag == "low_rating_high_rev":
        return tr("low_rating_with_high_estimated_revenue")
    m_pr = re.match(r"^price_rev_mismatch\(implied=(\$[0-9.]+)\)$", flag)
    if m_pr:
        return tr("listed_price_differs_from_the_implied_average", fmt_usd(float(m_pr.group(1)[1:])))
    m_gr = re.match(r"^extreme_growth\(([0-9]+)\)$", flag)
    if m_gr:
        return tr("extreme_growth", m_gr.group(1))
    return flag


def _select_price_bands(
    p_rows: list[dict[str, Any]],
) -> tuple[dict[str, Any] | None, dict[str, Any] | None, dict[str, Any] | None]:
    """Pick top volume band, sweet-spot band, and optional low-barrier mid/high band consistently."""
    valid_p_rows = [r for r in p_rows if r["price_bin"] != "未知" and r["count"] > 0]
    top_vol_band = max(valid_p_rows, key=lambda r: r["parent_units_sum"], default=None)

    def _sweet_score(r: dict[str, Any]) -> float:
        p_weight = 1.35 if r["price_bin"] in ("$25-35", "$35-50") else (0.75 if r["price_bin"] == "$15-25" else 1.0)
        rev_penalty = max(1.0, (r["avg_reviews"] or 500.0) / 500.0)
        return (r["parent_units_share_pct"] or 0.0) * p_weight / rev_penalty

    sweet_candidates = [
        r
        for r in valid_p_rows
        if r["price_bin"] not in ("<$15", "未知")
        and r["count"] >= 5
        and (r["parent_units_share_pct"] or 0.0) >= 15.0
    ]
    sweet_spot_band = max(sweet_candidates, key=_sweet_score, default=None)
    mid_high_bands = [
        r
        for r in valid_p_rows
        if r["price_bin"] in ("$25-35", "$35-50", "$50-75")
        and r["count"] >= 3
        and r["avg_reviews"] is not None
        and (sweet_spot_band is None or r["price_bin"] != sweet_spot_band["price_bin"])
    ]
    low_barrier_band = min(mid_high_bands, key=lambda r: r["avg_reviews"], default=None)
    return top_vol_band, sweet_spot_band, low_barrier_band


def _build_seller_opening_qa(
    metrics: dict[str, Any],
    merchant_decisions: dict[str, Any] | None = None,
) -> list[tuple[str, str]]:
    """Build the 4 seller-first opening Q&A rows answering worthiness, spec/price band, two samples, and pause triggers."""
    pm = metrics["parent_level_metrics"]
    sp = metrics["supply_profile"]
    bp = metrics["benchmark_pair"]
    unk = metrics["unknown_audit"]
    p_rows = metrics["distributions"]["price_band_detail"]["rows"]
    pk_bins = metrics["distributions"]["pack_size_bins"]["bins"]
    frozen_n = metrics["frozen_sample_size"]

    top_vol_band, sweet_spot_band, low_barrier_band = _select_price_bands(p_rows)
    non_unknown_tracks = [t for t in metrics["tracks"] if t["track_id"] != "unknown" and t["frozen_count"] > 0]
    lead_track = max(non_unknown_tracks, key=lambda t: t["frozen_revenue_share_pct"], default=None)
    valid_pk = [b for b in pk_bins if b["bin"] != "未知" and b["count"] > 0]
    top_pack = max(valid_pk, key=lambda b: b["count"], default=None)

    r_bins = {b["bin"]: b for b in metrics["distributions"]["review_bins"]["bins"]}
    under_500_cnt = (r_bins.get("<100", {}).get("count", 0)) + (r_bins.get("100-499", {}).get("count", 0))
    under_500_pct = round(under_500_cnt / max(1, frozen_n) * 100.0, 1)

    # Summarize Stage-2 readiness if present
    stage2_worth_note = ""
    stage2_pause_bits: list[str] = []
    stage2_profit_ready = False
    stage2_best_margin: float | None = None
    if merchant_decisions is not None:
        econ_skus = (merchant_decisions.get("economics") or {}).get("sku_economics") or []
        complete_skus = [s for s in econ_skus if s.get("status") == "complete"]
        missing_econ = [s for s in econ_skus if s.get("missing_inputs")]
        if complete_skus:
            stage2_profit_ready = True
            best_neu = max(
                complete_skus,
                key=lambda s: (s["scenarios"]["neutral"]["net_margin_pct"] if s["scenarios"]["neutral"]["net_margin_pct"] is not None else -999.0),
            )
            nm = best_neu["scenarios"]["neutral"]["net_margin_pct"]
            np_usd = best_neu["scenarios"]["neutral"]["net_profit_usd"]
            stage2_best_margin = nm
            if nm is not None:
                stage2_worth_note = tr("benchmark_earns_per_unit_in_the_base_case", best_neu['asin'], np_usd, nm)
            if nm is not None and nm <= 0:
                stage2_pause_bits.append(tr("benchmark_has_a_base_case_net_margin_of", best_neu['asin'], nm))
        elif missing_econ:
            stage2_worth_note = tr("comparable_factory_quotes_or_cost_assumptions_are_still")
            stage2_pause_bits.append(tr("wait_for_a_comparable_factory_quote_and_freight"))

        ad_cmps = merchant_decisions.get("ad_budget_comparison") or []
        tight_ads = [
            c["asin"]
            for c in ad_cmps
            for cc in c.get("caliber_comparisons") or []
            if cc.get("cpc_headroom_usd") is not None and cc["cpc_headroom_usd"] < 0
        ]
        if tight_ads:
            stage2_pause_bits.append(tr("observed_cpc_exceeds_breakeven_for_reduce_acquisition_costs", ', '.join(dict.fromkeys(tight_ads))))

        revs = (merchant_decisions.get("negative_reviews") or {}).get("per_asin") or []
        if revs and all(r.get("deduped_1_3_star_count", 0) == 0 for r in revs):
            stage2_pause_bits.append(tr("review_1_3_star_complaints_before_committing_to"))

        comp = (merchant_decisions.get("compliance") or {}).get("per_sku") or []
        pending_certs = sum(
            1
            for cs in comp
            for rq in cs.get("requirements") or []
            if "待" in (rq.get("verification_status") or "") or "未" in (rq.get("verification_status") or "")
        )
        if pending_certs > 0:
            stage2_pause_bits.append(tr("compliance_or_design_patent_checks_are_open_obtain", pending_certs))

    # Q1: Objective multi-factor verdict (never over-optimistic when profit/CPC are missing or margins are negative!)
    cr5_rev = pm["brand_cr5_revenue_pct"]
    new_6m = sp["new_6m_share_pct"]
    cn_hk_pct = sp["cn_hk_share_pct"]
    if merchant_decisions is not None:
        if stage2_profit_ready and stage2_best_margin is not None and stage2_best_margin <= 0:
            worth_verdict = tr("hold_off_the_base_case_loses_money_revisit")
        elif not stage2_profit_ready:
            worth_verdict = (
                tr("verify_profit_and_ad_costs_first_the_category")
                if cn_hk_pct >= 80
                else tr("verify_profit_and_ad_costs_before_deciding_the")
            )
        elif cr5_rev >= 60 and new_6m < 20:
            worth_verdict = tr("proceed_cautiously_a_few_brands_dominate_so_a")
        elif new_6m >= 25:
            worth_verdict = tr("worth_testing_new_listings_have_gained_traction_and")
        else:
            worth_verdict = tr("worth_testing_if_ad_and_return_costs_stay")
    else:
        if cr5_rev >= 60 and new_6m < 20:
            worth_verdict = tr("proceed_cautiously_a_few_brands_dominate_verify_margins")
        elif new_6m >= 25:
            worth_verdict = tr("take_the_category_to_the_next_stage_new")
        else:
            worth_verdict = tr("keep_researching_entry_depends_on_a_distinctive_product")
    q1 = (
        tr(
            "market_verdict",
            worth_verdict,
            frozen_n,
            fmt_usd0(pm['total_revenue_usd']),
            fmt_int(pm['total_units']),
            fmt_pct(cr5_rev),
            fmt_pct(new_6m),
            under_500_pct,
            fmt_pct(cn_hk_pct),
            stage2_worth_note,
        )
    )

    # Q2: Which spec & price band first? (Distinguish sweet-spot vs high-review volume trap!)
    spec_bits = []
    if lead_track:
        spec_bits.append(
            tr("leading_segment_products_of_revenue_median_price", lead_track['track_name'], lead_track['frozen_count'], fmt_pct(lead_track['frozen_revenue_share_pct']), fmt_usd(lead_track['price_median']))
        )
    if top_pack:
        spec_bits.append(tr("most_common_pack_size_products", top_pack['bin'], top_pack['count']))
    band_bits = []
    if sweet_spot_band:
        band_bits.append(
            tr("prioritize_products_of_units_and_only_reviews_on", sweet_spot_band['price_bin'], sweet_spot_band['count'], fmt_pct(sweet_spot_band['parent_units_share_pct']), sweet_spot_band['avg_reviews'])
        )
        if top_vol_band and top_vol_band["price_bin"] != sweet_spot_band["price_bin"]:
            band_bits.append(
                tr("the_highest_volume_band_is_competitive_products_of", top_vol_band['price_bin'], top_vol_band['count'], fmt_pct(top_vol_band['parent_units_share_pct']), top_vol_band['avg_reviews'])
            )
    elif top_vol_band:
        band_bits.append(
            tr("main_price_band_products_of_units_reviews_on", top_vol_band['price_bin'], top_vol_band['count'], fmt_pct(top_vol_band['parent_units_share_pct']), top_vol_band['avg_reviews'])
        )
    if low_barrier_band and (not top_vol_band or low_barrier_band["price_bin"] != top_vol_band["price_bin"]):
        band_bits.append(
            tr("test_the_higher_band_products_in_this_sample", low_barrier_band['price_bin'], low_barrier_band['count'], low_barrier_band['avg_reviews'])
        )
    q2 = (
        tr(
            "product_focus",
            tr("clause_separator").join(spec_bits) if spec_bits else tr("the_best_selling_design"),
            tr("clause_separator").join(band_bits) if band_bits else tr("cost_out_the_middle_of_the_main_price"),
            fmt_usd(sp['fba_fee_median']),
        )
    )

    # Q3: Which two samples to order first?
    if bp:
        a = bp["benchmark_a"]
        b = bp["benchmark_b"]
        hc = bp.get("high_ticket_contrast")
        hc_txt = tr("if_the_budget_allows_add_premium_listing_to", hc['asin'], hc['brand'], fmt_usd(hc['price_usd'])) if hc else ""
        q3 = (
            tr(
                "sample_recommendation",
                a['asin'],
                a['brand'],
                fmt_usd(a['price_usd']),
                fmt_int(a['monthly_units']),
                fmt_int(a['ratings_count']),
                b['asin'],
                b['brand'],
                fmt_usd(b['price_usd']),
                fmt_int(b['monthly_units']),
                fmt_int(b['ratings_count']),
                hc_txt,
            )
        )
    else:
        q3 = (
            tr("fewer_than_2_products_qualify_complete_the_main")
        )

    # Q4: When to pause?
    base_pauses = [
        tr("the_tax_inclusive_quote_exceeds_the_section_7"),
        tr("a_sample_fails_a_critical_section_8_test"),
        tr("keyword_cpc_exceeds_click_level_breakeven_with_no"),
        tr("the_factory_cannot_supply_required_certificates_or_the"),
    ]
    if unk["needs_detail_verification_warning"]:
        base_pauses.append(tr("unclassified_listings_account_for_of_revenue_verify_their", fmt_pct(unk['revenue_share_pct'])))
    all_pauses = stage2_pause_bits[:2] + base_pauses
    q4 = tr("pause_if_any_of_these_conditions_apply") + tr("clause_separator").join(tr("numbered_item", i, p) for i, p in enumerate(all_pauses[:5], 1)) + tr("period")

    return [
        (tr("1_is_this_category_worth_pursuing"), q1),
        (tr("2_which_specification_and_price_band_come_first"), q2),
        (tr("3_which_two_samples_should_i_order_first"), q3),
        (tr("4_when_should_i_pause"), q4),
    ]


def _build_entry_advice(metrics: dict[str, Any]) -> tuple[list[str], list[str]]:
    """Derive strictly evidence-backed entry recommendations and concrete risks from observed numbers."""
    pm = metrics["parent_level_metrics"]
    sp = metrics["supply_profile"]
    unk = metrics["unknown_audit"]
    sens = metrics["child_level_metrics"]["conflict_sensitivity"]
    p_rows = metrics["distributions"]["price_band_detail"]["rows"]
    anomalies = metrics["anomalies"]

    # Align primary price-band anchor with 1.1's sweet-spot selection
    top_vol_band, sweet_spot_band, low_barrier_band = _select_price_bands(p_rows)

    r_bins = {b["bin"]: b for b in metrics["distributions"]["review_bins"]["bins"]}
    under_500_cnt = (r_bins.get("<100", {}).get("count", 0)) + (r_bins.get("100-499", {}).get("count", 0))
    under_500_pct = round(under_500_cnt / max(1, metrics["frozen_sample_size"]) * 100.0, 1)

    non_unknown_tracks = [t for t in metrics["tracks"] if t["track_id"] != "unknown" and t["frozen_count"] > 0]
    lead_track = max(non_unknown_tracks, key=lambda t: t["frozen_revenue_share_pct"], default=None)

    frozen_n = metrics["frozen_sample_size"]
    advice: list[str] = []
    primary_band = sweet_spot_band or top_vol_band
    if sweet_spot_band and top_vol_band and sweet_spot_band["price_bin"] != top_vol_band["price_bin"]:
        advice.append(
            tr("priority_price_band_among_products_accounts_for_listings", frozen_n, sweet_spot_band['price_bin'], sweet_spot_band['count'], fmt_int(sweet_spot_band['parent_units_sum']), fmt_pct(sweet_spot_band['parent_units_share_pct']), sweet_spot_band['avg_rating'], sweet_spot_band['avg_reviews'], top_vol_band['avg_reviews'], top_vol_band['price_bin'], sweet_spot_band['price_bin'], fmt_usd(sp['fba_fee_median']))
        )
    elif primary_band:
        advice.append(
            tr("core_price_band_of_products_fall_in_with", frozen_n, primary_band['price_bin'], primary_band['count'], fmt_int(primary_band['parent_units_sum']), fmt_pct(primary_band['parent_units_share_pct']), primary_band['avg_rating'], primary_band['avg_reviews'], fmt_usd(sp['fba_fee_median']))
        )
    if low_barrier_band and (not primary_band or low_barrier_band["price_bin"] != primary_band["price_bin"]) and (not top_vol_band or low_barrier_band["price_bin"] != top_vol_band["price_bin"]):
        advice.append(
            tr("higher_price_hypothesis_in_the_products_studied_has", frozen_n, low_barrier_band['price_bin'], low_barrier_band['count'], fmt_pct(low_barrier_band['share_pct']), low_barrier_band['avg_reviews'], low_barrier_band['avg_rating'], frozen_n, fmt_pct(sp['new_6m_share_pct']), under_500_pct)
        )
    if lead_track:
        advice.append(
            tr("leading_design_represents_products_and_of_revenue_median", lead_track['track_name'], lead_track['frozen_count'], fmt_pct(lead_track['frozen_revenue_share_pct']), fmt_usd(lead_track['price_median']))
        )
    advice.append(
        tr("before_stocking_1_review_1_3_star_complaints")
    )

    risks: list[str] = [
        tr("competition_the_top_five_brands_take_of_revenue", fmt_pct(pm['brand_cr5_revenue_pct']), fmt_pct(pm['brand_cr10_revenue_pct']), fmt_pct(sp['cn_hk_share_pct']), fmt_pct(pm['fba_share_pct'])),
        tr("margin_definition_the_export_s_gross_margin_median", sp['platform_gross_margin_median_pct'] if sp['platform_gross_margin_median_pct'] is not None else '—', fmt_usd(sp['fba_fee_median'])),
        tr("seasonality_the_snapshot_covers_one_month_review_12", ', '.join(metrics.get('snapshot_months') or []) or tr("current_period")),
    ]
    if unk["needs_detail_verification_warning"]:
        top20_str = tr("list_separator").join(tr("ranked_listing", x['frozen_rank'], x['asin'], x['brand'], fmt_pct(x['revenue_share_pct'])) for x in unk["top20_unknown"])
        risks.append(
            tr("unclassified_listings_account_for_of_revenue", fmt_pct(unk['revenue_share_pct']))
            + (tr("including", top20_str) if top20_str else "")
            + tr("verify_the_listing_details_before_relying_on_segment")
        )
    if sens["excluded_conflict_families"] > 0:
        brands_str = tr("list_separator").join(map(display, sens["affected_brands"][:5]))
        risks.append(
            tr("omitted_variant_families_to_prevent_double_counting_conflicting", sens['excluded_conflict_families'], brands_str, fmt_int(sens['single_rep_units_sum']), fmt_usd0(sens['single_rep_revenue_usd']), fmt_pct(sens['single_rep_units_pct_of_frozen']))
        )
    if anomalies:
        top_anom = tr("list_separator").join(
            tr("ranked_listing", a['frozen_rank'], a['asin'], a['brand'], tr("list_separator").join(format_anomaly_flag_zh(f) for f in a['flags']))
            for a in anomalies[:4]
        )
        risks.append(
            tr("unusual_estimates_listings_bsr_above_100_000_or", len(anomalies), top_anom)
        )
    return advice, risks


def render_full_report_md(
    metrics: dict[str, Any],
    top100_47col: list[dict[str, Any]],
    *,
    image_mode: str = "https",
    assets_dir: Path | None = None,
    merchant_decisions: dict[str, Any] | None = None,
) -> str:
    pm = metrics["parent_level_metrics"]
    cm = metrics["child_level_metrics"]
    dc = metrics["disposition_counts"]
    sp = metrics["supply_profile"]
    bp = metrics["benchmark_pair"]
    anomalies = metrics["anomalies"]
    sens = cm["conflict_sensitivity"]
    frozen_n = metrics["frozen_sample_size"]
    undercoverage = metrics["undercoverage_count"]
    snap = ", ".join(metrics["snapshot_months"]) or tr("not_returned")
    market_name = display(MARKETPLACE_LABELS_ZH.get(metrics["marketplace"], metrics["marketplace"]))
    cat_label = metrics["category_label"]

    opening_qa = _build_seller_opening_qa(metrics, merchant_decisions=merchant_decisions)
    advice_list, risk_list = _build_entry_advice(metrics)
    if merchant_decisions is not None and merchant_decisions.get("social_feedback"):
        import social_feedback as sf_mod

        sf_adv, sf_rsk = sf_mod.render_social_selection_bullets(merchant_decisions["social_feedback"])
        if sf_adv:
            advice_list = advice_list[:-1] + sf_adv + advice_list[-1:]
        if sf_rsk:
            risk_list = risk_list + sf_rsk
    anomaly_by_asin = {a["asin"]: a for a in anomalies}

    title_suffix = (
        tr("market_margins_reviews_ads_compliance_and_social_feedback")
        if merchant_decisions is not None
        else tr("market_overview_and_benchmarks")
    )
    lines: list[str] = [
        tr("report_title", market_name, cat_label, title_suffix),
        "",
        tr("report_metadata", market_name, metrics['primary_keyword'], snap, metrics['collection_date'], frozen_n),
        tr("sample_selection", metrics['primary_pool_count'], frozen_n),
        "",
        tr("product_data_top100_candidates_47col_csv_products_47", len(top100_47col)),
        "",
        tr("1_product_selection_and_next_steps"),
        "",
        tr("1_1_four_decisions_for_the_seller"),
        "",
        tr("seller_question_findings_and_next_steps"),
        "|---|---|",
    ]
    for q_title, q_ans in opening_qa:
        lines.append(report_format("| **{0}** | {1} |", q_title, q_ans))
    lines.extend(
        [
            "",
            tr("indicator_sample_result_interpretation"),
            "|---|---|---|",
            tr("estimated_monthly_sales_products_units_one_observation_per", frozen_n, fmt_usd0(pm['total_revenue_usd']), fmt_int(pm['total_units']), snap),
            tr("price_and_reviews_median_average_rating_and_reviews", fmt_usd(pm['price_median']), fmt_usd(pm['price_min']), fmt_usd(pm['price_max']), pm['avg_rating'], pm['avg_reviews'], pm['top10_avg_reviews']),
            tr("brand_concentration_top_five_of_revenue_of_units", fmt_pct(pm['brand_cr5_revenue_pct']), fmt_pct(pm['brand_cr5_units_pct']), pm['distinct_brands'], fmt_pct(pm['brand_cr10_revenue_pct']), fmt_pct(pm['brand_cr10_units_pct'])),
            tr("fulfillment_and_launches_fba_launched_in_the_past", fmt_pct(pm['fba_share_pct']), fmt_pct(sp['new_6m_share_pct']), fmt_pct(sp['cn_hk_share_pct']), fmt_usd(sp['fba_fee_median'])),
            "",
            tr("1_2_which_opportunities_to_test"),
            "",
        ]
    )
    for item in advice_list:
        lines.append(f"- {item}")
    lines.extend(["", tr("1_3_risks_and_reasons_to_pause"), ""])
    for item in risk_list:
        lines.append(f"- {item}")
    lines.append("")

    # Chapter 2: Two-Product Same-Band Benchmark & Optional High-Price Contrast
    lines.append(tr("2_which_two_products_to_sample"))
    lines.append("")
    if bp:
        a = bp["benchmark_a"]
        b = bp["benchmark_b"]
        hc = bp.get("high_ticket_contrast")
        diff = bp["differences"]
        a_pack = tr("pcs", a['pack_size']) if a["pack_size"] else tr("unspecified")
        b_pack = tr("pcs", b['pack_size']) if b["pack_size"] else tr("unspecified")
        a_margin = tr("percentage_one_decimal", a['platform_gross_margin_pct']) if a["platform_gross_margin_pct"] is not None else "—"
        b_margin = tr("percentage_one_decimal", b['platform_gross_margin_pct']) if b["platform_gross_margin_pct"] is not None else "—"
        gap_txt = tr("price_difference", diff['price_gap_usd']) if diff["price_gap_usd"] is not None else "—"
        a_avg_txt = tr("average", fmt_usd(a['average_price_usd'])) if a.get("average_price_usd") else ""
        b_avg_txt = tr("average", fmt_usd(b['average_price_usd'])) if b.get("average_price_usd") else ""
        lines.extend(
            [
                tr("from_products_compare_benchmark_a_and_benchmark_b", frozen_n, a['role'], b['role']),
                "",
                tr("measure_benchmark_a", a["brand"], a["frozen_rank"], b["brand"], b["frozen_rank"]),
                "|---|---|---|",
                tr("asin_link", a['asin'], a['asin_url'], b['asin'], b['asin_url']),
                tr("segment", a['track_name'], b['track_name']),
                tr("price_pack_size", fmt_usd(a['price_usd']), a_avg_txt, a_pack, fmt_usd(b['price_usd']), b_avg_txt, b_pack),
                tr("monthly_units_revenue_est_units_units", fmt_int(a['monthly_units']), fmt_usd0(a['monthly_revenue_usd']), fmt_int(b['monthly_units']), fmt_usd0(b['monthly_revenue_usd'])),
                tr("category_bsr_rating_reviews", fmt_int(a['bsr']), a['rating'] or '—', fmt_int(a['ratings_count']), fmt_int(b['bsr']), b['rating'] or '—', fmt_int(b['ratings_count'])),
                tr("listing_date_variants", a['available_date'] or '—', fmt_int(a['variation_num']), b['available_date'] or '—', fmt_int(b['variation_num'])),
                tr("fba_fee_package_weight", fmt_usd(a['fba_fee']), a['package_weight'] or '—', fmt_usd(b['fba_fee']), b['package_weight'] or '—'),
                tr("platform_gross_margin", a_margin, b_margin),
                "",
                tr("2_1_what_to_compare_in_the_samples"),
                "",
                tr("b_s_price_differs_from_a_s_by", gap_txt, diff['revenue_ratio_a_over_b'] or '—'),
                tr("a_has_times_as_many_reviews_as_b", diff['review_barrier_ratio_a_over_b'] or '—', fmt_int(a['ratings_count']), fmt_int(b['ratings_count'])),
                tr("a_has_variants_and_b_has_the_top", fmt_int(a['variation_num']), fmt_int(b['variation_num']), sp.get('variation_profile', {}).get('top10_avg_variations') if sp.get('variation_profile', {}).get('top10_avg_variations') is not None else '—', sp.get('variation_profile', {}).get('strategy_hint') or tr("start_with_one_main_specification_to_test_conversion")),
                (tr("benchmark_same_segment", a["track_name"]) if diff["same_track"]
                 else tr("benchmark_different_segments", a["track_name"], b["track_name"])),
            ]
        )
        if hc:
            hc_pack = tr("pcs", hc['pack_size']) if hc["pack_size"] else tr("unspecified")
            lines.append(
                tr("optional_premium_reference_price_monthly_sales_units_rating", hc['asin'], hc['asin_url'], hc['brand'], hc['frozen_rank'], hc['track_name'], fmt_usd(hc['price_usd']), hc_pack, fmt_int(hc['monthly_units']), fmt_usd0(hc['monthly_revenue_usd']), hc['rating'] or '—', fmt_int(hc['ratings_count']))
            )
        lines.append("")
    else:
        lines.extend([tr("fewer_than_2_products_qualify_for_a_benchmark"), ""])

    # Chapters 3 & 4 from standalone analytical generator (split cleanly at ## 4.1)
    tables_md = render_tables_and_charts_md(metrics)
    body_lines = tables_md.splitlines()[3:]  # skip standalone H1 + blockquote
    split_idx = next((i for i, ln in enumerate(body_lines) if ln.startswith("## 4.1 ")), len(body_lines))
    ch3_body = demote_headings("\n".join(body_lines[:split_idx]).strip())
    ch4_body = demote_headings("\n".join(body_lines[split_idx:]).strip())

    lines.extend(
        [
            tr("3_brands_and_product_segments"),
            "",
            ch3_body,
            "",
            tr("4_pricing_reviews_and_supply"),
            "",
            ch4_body,
            "",
        ]
    )

    # Chapter 5: Track Representative Products (clean 5.1..5.9 numbering!)
    cards_md = render_product_cards_md(metrics, image_mode=image_mode, assets_dir=assets_dir, heading_prefix="5")
    cards_body = demote_headings("\n".join(cards_md.splitlines()[4:]))
    lines.extend(
        [
            tr("5_representative_products_by_segment"),
            "",
            cards_body,
            "",
        ]
    )

    # Chapter 6: top 20 products, companion CSV filename, and anomaly marks
    preview_n = min(20, len(top100_47col))
    lines.extend(
        [
            tr("6_product_data_top_listings", preview_n),
            "",
            tr("the_table_shows_the_top_of_products_marks", len(top100_47col), preview_n),
            "",
            tr("product_data_top100_candidates_47col_csv_products_47", len(top100_47col)),
            "",
            tr("preview_columns"),
            "|---:|---|---:|---:|---|---:|---|",
        ]
    )
    for r in top100_47col[:20]:
        asin = r["ASIN"]
        url = r["商品链接"]
        price_v = to_float(r["当前售价"])
        rev_v = to_float(r["近30天月销售额"])
        u_v = to_int(r["月销量(精灵估算)"])
        bsr_v = to_int(r["大类BSR"])
        rat_cnt = to_int(r["评论数"])
        anom_mark = " ⚠️" if asin in anomaly_by_asin else ""
        lines.append(
            tr("product_preview_row", r['销量排名'], asin, url, r['品牌'], tr("decimal_price", price_v) if price_v is not None else '—', fmt_int(u_v), fmt_usd0(rev_v), r['星级'], fmt_int(rat_cnt), fmt_int(bsr_v), r['上架时间'], anom_mark)
        )
    lines.append("")

    # Chapters 7-10: Stage-2 Merchant Decisions (Unit Economics, 1-3★ Reviews, ABA/SIF/CPC, Compliance)
    if merchant_decisions is not None:
        import merchant_decisions as md_mod

        lines.append(md_mod.render_merchant_decisions_md(merchant_decisions).rstrip())
        lines.append("")

    # Appendix: Engineering Audit + Conflict Sensitivity + Provenance
    pfc = metrics["pre_filter_identity_control"]
    pfc_hist = tr("list_separator").join(tr("parent_groups_of_size", k, v) for k, v in pfc["group_size_histogram"].items())
    sif_self_cnt = (pfc.get("identity_source_counts") or {}).get("sif_self_parent", 0)
    ex_pump = dc.get("excluded_pump_only", 0)
    ex_food = dc.get("excluded_food_sealer", 0)
    ex_unres = dc.get("excluded_unresolved_parent", 0)
    ex_confl = dc.get("excluded_duplicate_parent_conflict", 0)

    lines.extend(
        [
            tr("appendix_methods_data_sources_and_limitations"),
            "",
            tr("a1_selection_parent_checks_and_sensitivity_to_exclusions"),
            "",
            tr("parent_checks_rows_keepa_identified_parents_for_rows", pfc['total_rows'], pfc.get('keepa_covered_rows', 0), pfc['total_rows'], sif_self_cnt, pfc_hist, pfc['unknown_parent_rows'], undercoverage),
            "",
            tr("selection_audit_candidate_audit_csv_rows_columns_supplemental", metrics['primary_pool_count'], len(AUDIT_COLUMNS), metrics['supplemental_external_count']),
            "",
            tr("decision_candidate_rows_code"),
            "|---|---:|---|",
        ]
    )
    for code, label in DISPOSITION_LABELS_ZH.items():
        cnt = dc.get(code, 0)
        lines.append(report_format("| {0} | {1} | `{2}` |", label, cnt, code))
    lines.append(
        tr("main_search_total_candidate_audit_csv", metrics['primary_pool_count'])
    )
    lines.append("")

    if cm["conflict_groups"]:
        aff_tracks = tr("list_separator").join(tr("groups", k, v) for k, v in sens["affected_tracks"].items()) or tr("none")
        if cm["conflict_observed_child_rows"] > 0 and cm["conflict_observed_child_units_sum"] is not None:
            child_obs_summary = (
                tr(
                    "the_variant_search_showvariation_y_returned_matched_30",
                    cm['conflict_observed_child_rows'],
                    fmt_int(cm['conflict_observed_child_units_sum']),
                )
            )
        else:
            child_obs_summary = tr("the_variant_search_showvariation_y_returned_no_matched")
        lines.extend(
            [
                tr("sensitivity_excluded_families_rows_for_these_families_counting", cm['conflict_groups_count'], cm['conflict_member_rows_total'], child_obs_summary, fmt_int(sens['single_rep_units_sum']), fmt_usd0(sens['single_rep_revenue_usd']), tr("list_separator").join(map(display, sens['affected_brands'])), aff_tracks),
                "",
                tr("keepa_parent_asin_brand_child_asins_listing_monthly"),
                "|---|---|---|---|---:|",
            ]
        )
        for g in cm["conflict_groups"]:
            mem_txt = tr("clause_separator").join(
                tr("child_units", m['asin'], fmt_int(m['parent_level_monthly_sales_units']), fmt_int(m['child_variant_30d_units']) if m['child_variant_30d_units'] is not None else tr("no_matched_observation"))
                for m in g["members"]
            )
            rev_txt = (
                ", ".join(g["members_in_keepa_reverse_list"])
                if g["members_in_keepa_reverse_list"]
                else (tr("no_matches") if g["keepa_reverse_variations_count"] > 0 else tr("not_checked"))
            )
            c_sum = (
                f"{fmt_int(g['observed_child_units_sum'])}({g['observed_child_coverage']})"
                if g["observed_child_units_sum"] is not None
                else tr("no_matched_observation")
            )
            lines.append(report_format("| `{0}` | {1} | {2} | {3} | {4} |", g['parent_asin'], g['brand'], mem_txt, rev_txt, c_sum))
        lines.append("")

    if anomalies:
        lines.extend(
            [
                tr("a2_listings_with_unusual_estimates"),
                "",
                tr("rank_asin_brand_price_est_units_revenue_bsr"),
                "|---:|---|---:|---:|---|---|",
            ]
        )
        for a in anomalies:
            flag_labels = tr("clause_separator").join(format_anomaly_flag_zh(f) for f in a["flags"])
            lines.append(
                tr("anomaly_row", a['frozen_rank'], a['asin'], a['brand'], fmt_usd(a['price_usd']), fmt_int(a['units']), fmt_usd0(a['revenue_usd']), fmt_int(a['bsr']), fmt_int(a['ratings_count']), a['rating'], flag_labels)
            )
        lines.append("")

    detail_audit = metrics.get("detail_verification_audit") or []
    if detail_audit:
        lines.extend(
            [
                tr("a3_product_page_verification_and_discrepancies"),
                "",
                tr("product_page_details_aboutitemfivepoint_were_used_only_to"),
                "",
                tr("asin_from_title_verified_segment_differences_from_snapshot"),
                "|---|---|---|---|",
            ]
        )
        for da in detail_audit:
            conflict = display(da.get("spec_conflict") or tr("price_and_title_agree")).replace("|", "/")
            lines.append(
                report_format("| `{0}` | {1} | **{2}** | {3} |", da['asin'], da['track_title_only_name'], da['final_track_name'], conflict)
            )
        lines.append("")

    # Scope boundary & AIsa provenance
    prov = metrics["provenance"]
    if merchant_decisions is not None:
        scope_heading = tr("a4_full_report_scope_and_sources")
        scope_done = (
            tr(
                "coverage_screened_candidates_excluded_off_category_unresolved_and",
                metrics['primary_pool_count'],
                ex_pump + ex_food,
                ex_unres,
                ex_confl,
                frozen_n,
            )
        )
        scope_boundary = tr("limitations_quotes_costs_reviews_cpc_certificates_and_social")
    else:
        scope_heading = tr("a4_scope_and_sources")
        scope_done = tr("coverage_screened_candidates_excluding_off_category_unresolved_and", metrics['primary_pool_count'], ex_pump + ex_food, ex_unres, ex_confl, frozen_n)
        scope_boundary = tr("full_analysis_run_collect_stage_py_plan_next")
    lines.extend(
        [
            scope_heading,
            "",
            scope_done,
            scope_boundary,
            tr("source_records_input_mode", prov.get('input_mode', 'unknown'))
            + (tr("run_id", prov.get('run_id')) if prov.get("run_id") else "")
            + tr("main_search_matches", prov.get('page1', {}).get('total', tr("unknown"))),
        ]
    )
    if prov.get("stage_ledger"):
        for entry in prov["stage_ledger"]:
            orig = tr("source", entry['source_origin']) if entry.get("source_origin") else ""
            lines.append(
                tr("stage_calls_collected", entry['stage'], entry['file'], orig, entry['call_count'], entry['ingested_at_utc'])
                + (tr("reported_cost", entry['reported_cost_usd']) if entry.get("reported_cost_usd") else "")
            )
    if merchant_decisions is not None and merchant_decisions.get("stage2_ledger"):
        for entry in merchant_decisions["stage2_ledger"]:
            orig = tr("source", entry['source_origin']) if entry.get("source_origin") else ""
            lines.append(
                tr("stage_2_calls_inputs_recorded", entry['stage'], entry['file'], orig, entry['call_count'], entry['ingested_at_utc'])
                + (tr("reported_cost", entry['reported_cost_usd']) if entry.get("reported_cost_usd") else "")
            )
    if merchant_decisions is not None:
        kw_fill = (merchant_decisions.get("keyword_competition") or {}).get("source_fill_audit") or []
        for fa in kw_fill:
            lines.append(
                tr("keyword_source_period_rows", fa['source_tool'], fa['source_tool_label'], fa['window'], fa['row_count'])
            )
    if not prov.get("stage_ledger"):
        lines.append(tr("sellersprite_page_1_request_id", prov.get('page1', {}).get('request_id') or tr("not_returned")))
        lines.append(tr("sellersprite_page_2_request_id", (prov.get('page2') or {}).get('request_id') or tr("not_returned")))
        lines.append(tr("keepa_request_ids_pages_1_and_2", prov.get('keepa_page1_request_id') or tr("not_returned"), prov.get('keepa_page2_request_id') or tr("not_returned")))
        lines.append(
            tr("product_detail_request_ids", ', '.join(prov.get('detail_verification_request_ids') or []) or tr("not_run"))
        )
    for sq in prov.get("supplemental_queries") or []:
        lines.append(
            tr("supplemental_search_term_minprice_results_returned_matches", sq['call_id'], sq['keyword'], sq['minPrice'], sq['returned_count'], sq['total_matched'])
        )
    lines.append("")
    return "\n".join(lines).strip() + "\n"


def write_csv(path: Path, fieldnames: list[str], rows: list[dict[str, Any]]) -> None:
    """Write CSV with UTF-8 BOM (`utf-8-sig`) so Windows Excel opens Chinese headers cleanly."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8-sig", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=fieldnames, extrasaction="ignore")
        writer.writeheader()
        for r in rows:
            writer.writerow({k: ("" if r.get(k) is None else display(r.get(k))) for k in fieldnames})


AUDIT_COLUMNS: list[str] = [
    "raw_rank",
    "source_page",
    "asin",
    "parent_asin",
    "identity_source",
    "identity_status",
    "parent_group_count",
    "disposition",
    "disposition_zh",
    "exclusion_reason",
    "frozen_top100_rank_str",
    "included_in_parent_additive_total",
    "anomaly_flags_str",
    "track_id",
    "track_name",
    "track_evidence",
    "track_classification_source",
    "track_title_only",
    "detail_evidence_snippet",
    "detail_request_id",
    "detail_spec_conflict",
    "price_usd",
    "price_bin",
    "rating",
    "rating_bin",
    "ratings_count",
    "review_bin",
    "pack_size",
    "pack_size_bin",
    "parent_level_monthly_sales_units",
    "parent_level_monthly_sales_revenue",
    "child_variant_30d_units",
    "child_sales_source",
    "keepa_monthly_sold_lower_bound",
    "brand",
    "seller_name_raw",
    "node_leaf",
    "bsr",
    "available_date",
    "fulfillment",
    "sku",
    "image_url",
    "asin_url",
    "title",
]

SUPPLEMENTAL_COLUMNS: list[str] = [
    "source_file",
    "call_id",
    "query_keyword",
    "query_rank",
    "asin",
    "in_primary_pool",
    "excluded_from_frozen_stats",
    "track_id",
    "track_name",
    "track_evidence",
    "brand",
    "price_usd",
    "rating",
    "ratings_count",
    "bsr",
    "parent_level_monthly_sales_units",
    "parent_level_monthly_sales_revenue",
    "available_date",
    "image_url",
    "asin_url",
    "title",
]


def write_outputs(
    result: dict[str, Any],
    output_dir: Path,
    *,
    lang: str = "zh",
    image_mode: str = "https",
    assets_dir: Path | None = None,
) -> dict[str, Path]:
    with report_language(lang, result["metrics"]["marketplace"]):
        return _write_outputs(result, output_dir, image_mode=image_mode, assets_dir=assets_dir)


def _write_outputs(
    result: dict[str, Any],
    output_dir: Path,
    *,
    image_mode: str = "https",
    assets_dir: Path | None = None,
) -> dict[str, Path]:
    output_dir.mkdir(parents=True, exist_ok=True)
    paths: dict[str, Path] = {}

    p_top100 = output_dir / "top100-candidates-47col.csv"
    write_csv(p_top100, COLUMNS_47, result["top100_47col"])
    paths["top100_47col_csv"] = p_top100

    p_audit = output_dir / "candidate-audit.csv"
    write_csv(p_audit, AUDIT_COLUMNS, result["audit_rows"])
    paths["candidate_audit_csv"] = p_audit

    p_supp = output_dir / "supplemental-candidates.csv"
    write_csv(p_supp, SUPPLEMENTAL_COLUMNS, result["supplemental_rows"])
    paths["supplemental_candidates_csv"] = p_supp

    p_metrics = output_dir / "first-batch-metrics.json"
    with p_metrics.open("w", encoding="utf-8") as fh:
        json.dump(export_descriptions(result["metrics"]), fh, ensure_ascii=False, indent=2)
    paths["metrics_json"] = p_metrics

    metrics = result["metrics"]
    decisions = result.get("merchant_decisions")

    p_tables = output_dir / "tables-and-charts.md"
    p_tables.write_text(render_tables_and_charts_md(metrics), encoding="utf-8")
    paths["tables_and_charts_md"] = p_tables

    p_cards = output_dir / "product-cards.md"
    p_cards.write_text(
        render_product_cards_md(metrics, image_mode=image_mode, assets_dir=assets_dir),
        encoding="utf-8",
    )
    paths["product_cards_md"] = p_cards

    if result.get("merchant_decisions") is not None:
        p_dec = output_dir / "merchant-decisions.json"
        with p_dec.open("w", encoding="utf-8") as fh:
            json.dump(export_descriptions(result["merchant_decisions"]), fh, ensure_ascii=False, indent=2)
        paths["merchant_decisions_json"] = p_dec

    p_report = output_dir / "first-batch-report.md"
    p_report.write_text(
        render_full_report_md(
            metrics,
            result["top100_47col"],
            image_mode=image_mode,
            assets_dir=assets_dir,
            merchant_decisions=decisions,
        ),
        encoding="utf-8",
    )
    paths["first_batch_report_md"] = p_report

    return paths


def main() -> int:
    parser = argparse.ArgumentParser(description="Build deterministic Amazon market report outputs (Stage 1 or full Stage 1 + Stage 2).")
    src_group = parser.add_mutually_exclusive_group(required=True)
    src_group.add_argument(
        "--run-dir",
        type=Path,
        help="Fresh blank-input run directory initialized with `collect_stage.py` (`run-manifest.json` + `raw/`).",
    )
    src_group.add_argument(
        "--evidence-dir",
        type=Path,
        help="Legacy archive-replay evidence directory (requires --allow-legacy-evidence unless run-manifest.json exists).",
    )
    parser.add_argument(
        "--allow-legacy-evidence",
        action="store_true",
        help="Explicitly allow replaying pre-baked legacy compound JSON files. NEVER use for fresh blank-input requests.",
    )
    parser.add_argument("--output-dir", required=True, type=Path, help="Directory where report outputs are written.")
    parser.add_argument("--lang", choices=LANGUAGES, default="zh", help="Language for the report and CSV descriptions (default: zh).")
    parser.add_argument("--top-n", type=int, default=100, help="Target frozen valid parent group sample size (default: 100).")
    parser.add_argument("--collection-date", default="", help="Observation collection date (YYYY-MM-DD).")
    parser.add_argument(
        "--profile",
        choices=("auto", "travel_vacuum_bags", "generic"),
        default="auto",
        help="Category track profile (default: auto).",
    )
    parser.add_argument(
        "--report-mode",
        choices=("auto", "first-batch", "full"),
        default="auto",
        help="Report scope: auto (full when Stage-2 data is present, else first-batch), first-batch, or full (always render Chapters 7-10 with explicit gaps/formulas).",
    )
    parser.add_argument(
        "--target-asins",
        default="",
        help="Optional comma-separated 2 primary benchmark ASINs for Stage-2 merchant decisions.",
    )
    parser.add_argument(
        "--contrast-asin",
        default="",
        help="Optional high-price contrast ASIN for Stage-2 merchant decisions.",
    )
    parser.add_argument(
        "--assumptions",
        type=Path,
        default=None,
        help="Optional path to explicit merchant_assumptions JSON file (overrides manifest assumptions if provided).",
    )
    parser.add_argument(
        "--image-mode",
        choices=("https", "local-assets"),
        default="https",
        help="Image reference mode for Markdown reports (default: https).",
    )
    parser.add_argument(
        "--assets-dir",
        type=Path,
        default=None,
        help="Optional assets/ directory when --image-mode=local-assets.",
    )
    args = parser.parse_args()

    if args.run_dir is not None:
        evidence = load_manifest_evidence(args.run_dir, explicit_profile=args.profile)
    else:
        assert args.evidence_dir is not None
        if (args.evidence_dir / "run-manifest.json").exists():
            evidence = load_manifest_evidence(args.evidence_dir, explicit_profile=args.profile)
        elif args.allow_legacy_evidence:
            evidence = load_compound_evidence(args.evidence_dir, explicit_profile=args.profile)
        else:
            raise SystemExit(
                "Refusing to load unmanifested pre-baked JSON files without --allow-legacy-evidence. "
                "For a fresh collection from blank input, use `scripts/collect_stage.py init` + Setall `aisa_run` + `--run-dir`."
            )

    assumptions_override = (
        json.loads(args.assumptions.read_text(encoding="utf-8"))
        if args.assumptions is not None
        else None
    )
    target_asins = [a.strip() for a in args.target_asins.split(",") if a.strip()] if args.target_asins else None

    result = build_first_batch(
        evidence,
        top_n=args.top_n,
        collection_date=args.collection_date,
        report_mode=args.report_mode,
        target_asins=target_asins,
        contrast_asin=args.contrast_asin,
        assumptions_override=assumptions_override,
    )
    paths = write_outputs(
        result,
        args.output_dir,
        lang=args.lang,
        image_mode=args.image_mode,
        assets_dir=args.assets_dir or (args.output_dir / "assets"),
    )
    summary = {
        "schema_version": result["metrics"]["schema_version"],
        "report_mode": result["metrics"].get("report_mode", "first-batch"),
        "input_mode": result["metrics"]["provenance"].get("input_mode"),
        "category_profile": result["metrics"]["category_profile"],
        "frozen_sample_size": result["metrics"]["frozen_sample_size"],
        "target_top_n": result["metrics"]["target_top_n"],
        "undercoverage_count": result["metrics"]["undercoverage_count"],
        "primary_pool_count": result["metrics"]["primary_pool_count"],
        "unknown_revenue_share_pct": result["metrics"]["unknown_audit"]["revenue_share_pct"],
        "anomalies_count": len(result["metrics"]["anomalies"]),
        "disposition_counts": result["metrics"]["disposition_counts"],
        "outputs": {k: str(v) for k, v in paths.items()},
    }
    if result.get("merchant_decisions") is not None:
        md_res = result["merchant_decisions"]
        summary["stage2_target_asins"] = [s["asin"] for s in md_res["target_skus"]]
        summary["stage2_economics_statuses"] = {
            se["asin"]: se["status"] for se in md_res["economics"]["sku_economics"]
        }
        summary["stage2_keyword_status"] = md_res["keyword_competition"]["status"]
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
