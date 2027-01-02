#!/usr/bin/env python3
"""Stage-2 merchant decision modules for the Amazon Market Report skill.

Covers the four operating decisions required before placing a sourcing/PO order,
strictly bound to this run's manifest-verified AIsa or workspace evidence:
  1. Per-SKU sourcing quote matching, unit/MOQ/FX/freight normalization, 3-scenario
     net profit, max acceptable sourcing cost ceiling, and breakeven ACOS / CPC.
  2. 1-3 star real buyer review deduplication, per-ASIN theme frequency, quote
     evidence, sample inspection steps, and sample rejection (kill) criteria.
  3. Same-marketplace / same-window keyword ABA / SIF / CPC and strictly separated
     conversion calibers, natural vs ad competition, and breakeven/budget comparison.
  4. Per-SKU compliance and IP/design-patent verification matrix by actual product
     morphology & marketplace — never fabricating passes or reusing cross-category data.

Zero external dependencies (Python 3 standard library only).
"""

from __future__ import annotations

import csv
import hashlib
import json
import math
import re
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

from report_locale import ReportText, display, join_messages, message, message_format, report_format, tr

LB_TO_KG = 0.45359237
OZ_TO_KG = 0.028349523125

# Deterministic review defect themes (with sample inspection steps and kill criteria).
# Covers travel vacuum bags & general consumer/electromechanical products cleanly.
REVIEW_THEMES: list[dict[str, Any]] = [
    {
        "theme_id": "seal_leak_retention",
        "theme_name": message("leaks_loss_of_vacuum"),
        "patterns": [
            r"\bleak(?:s|ed|ing|y)?\b",
            r"re-?inflat",
            r"\binflat(?:ed|es|ing)\b",
            r"won'?t\s+(?:stay\s+(?:sealed|compressed|flat|vacuum)|seal\b|hold\s+(?:the\s+|a\s+)?(?:air|suction|seal|vacuum))",
            r"doesn'?t\s+(?:stay\s+sealed|seal\b|hold\s+(?:the\s+|a\s+)?(?:air|suction|seal|vacuum))",
            r"(?:does|did)\s+not\s+(?:stay\s+sealed|seal\b|hold\s+(?:the\s+|a\s+)?(?:air|suction|seal|vacuum))",
            r"not\s+hold(?:ing)?\s+(?:the\s+|a\s+)?(?:air|suction|seal|vacuum)",
            r"lost\s+(?:its\s+)?(?:suction|vacuum|seal|air)",
            r"air\s+(?:gets|came|seeped|leaked|went)\s+(?:back\s+)?in",
            r"fill(?:ed|s)?\s+(?:back\s+)?(?:up\s+)?with\s+air",
            r"puff(?:ed|s)?\s+(?:back\s+)?up",
            r"\bunseal(?:ed|s|ing)?\b",
            r"漏气|保压|回弹|鼓起",
        ],
        "inspection_step": message("compress_identical_coats_wait_72_hours_apply_a"),
        "kill_criterion": message("reject_any_bag_that_rebounds_more_than_15"),
        "visual_deliverable": message("film_the_72_hour_thickness_comparison_and_underwater"),
    },
    {
        "theme_id": "pump_power_battery",
        "theme_name": message("weak_suction_battery_or_charging_failure"),
        "patterns": [
            r"\bpump\b.*(?:weak|slow|died|dead|stopped|broken|noisy|loud|overheat|hot|charge|battery|burn|junk|useless|no\s+good|terrible|horrible|awful|worthless|failed|defective|shock|doesn'?t\s+work|didn'?t\s+work|does\s+not\s+work|did\s+not\s+work)",
            r"(?:weak|slow|dead|broken|noisy|loud|overheat|defective)\s+(?:suction|pump|motor|battery)",
            r"won'?t\s+charge|battery\s+(?:died|dead|drains|lasts)",
            r"stopped\s+working|electric\s+shock|toxic\s+fumes|overheating\s+pump",
            r"吸力弱|泵坏|充不了电|续航|发热|噪音",
        ],
        "inspection_step": message("test_repeated_cycles_on_a_full_charge_record"),
        "kill_criterion": message("reject_if_fewer_than_10_cycles_per_charge"),
        "visual_deliverable": message("show_a_timed_test_in_the_first_3"),
    },
    {
        "theme_id": "zipper_material_tear",
        "theme_name": message("zipper_failure_torn_material"),
        "patterns": [
            r"\bzipper\b|\bzip\b|\bslider\b|\bclip\b",
            r"\brip(?:ped|s|ping)?\b|\btor[en]\b|\btear(?:s|ing)?\b|\bhole(?:s)?\b|\bpuncture|\bthin\b|\bflimsy\b|\bsplit\b|\bseam\b",
            r"拉链|滑片|破损|撕裂|太薄|爆边",
        ],
        "inspection_step": message("measure_pa_pe_or_tpu_film_thickness_open"),
        "kill_criterion": message("reject_if_the_zipper_derails_the_slider_comes"),
        "visual_deliverable": message("photograph_film_layers_and_the_slider_close_up"),
    },
    {
        "theme_id": "valve_interface_fit",
        "theme_name": message("loose_valve_incompatible_nozzle"),
        "patterns": [
            r"\bvalve\b|\bnozzle\b|\bcap\b|\bseal\s+ring\b|\bgasket\b|\badapter\b",
            r"doesn'?t\s+fit\s+(?:the\s+)?(?:pump|valve|vacuum)",
            r"气阀|阀盖|接口|不匹配|垫片",
        ],
        "inspection_step": message("check_the_silicone_valve_and_threads_refit_the"),
        "kill_criterion": message("reject_a_loose_or_misaligned_valve_a_leaking"),
        "visual_deliverable": message("show_nozzle_alignment_in_3_steps_identify_the"),
    },
    {
        "theme_id": "size_capacity_mismatch",
        "theme_name": message("undersized_capacity_differs_from_listing"),
        "patterns": [
            r"\btoo\s+small\b|\bsmaller\s+than\b|\bwrong\s+size\b|\bdoesn'?t\s+fit\b.*(?:suitcase|luggage|carry[- ]?on|clothes|blanket|comforter)",
            r"misleading\s+size|tiny\s+bags|barely\s+fits",
            r"尺寸小|装不下|与描述不符",
        ],
        "inspection_step": message("measure_each_size_and_test_it_in_a"),
        "kill_criterion": message("reject_or_resize_if_dimensions_differ_by_over"),
        "visual_deliverable": message("photograph_each_size_in_a_20_inch_carry"),
    },
    {
        "theme_id": "missing_parts_packaging",
        "theme_name": message("missing_parts_damaged_packaging"),
        "patterns": [
            r"\bmissing\b|\bnot\s+included\b|\bno\s+pump\b|\bno\s+clip|\bno\s+cable|\bwrong\s+count\b|\bonly\s+\d+\s+bags",
            r"damaged\s+(?:box|package|packaging)|used\s+item|returned\s+item",
            r"缺件|少发|漏发|包装破损",
        ],
        "inspection_step": message("check_bags_sliders_cable_instructions_and_suffocation_warnings"),
        "kill_criterion": message("reject_if_the_factory_lacks_a_weight_check"),
        "visual_deliverable": message("photograph_the_complete_contents_and_label_quantities_and"),
    },
    {
        "theme_id": "functionality_general_quality",
        "theme_name": message("poor_workmanship_functional_failure"),
        "patterns": [
            r"didn'?t\s+work|doesn'?t\s+work|does\s+not\s+work|did\s+not\s+work|not\s+working|waste\s+of\s+money|poor\s+quality|cheap(?:ly)?\s+made|broke\s+(?:after|on\s+first)|\buseless\b|\bgarbage\b|\btrash\b",
            r"无法使用|质量差|做工差",
        ],
        "inspection_step": message("run_3_complete_travel_cycles_pack_evacuate_open"),
        "kill_criterion": message("reject_if_a_core_component_fails_in_any"),
        "visual_deliverable": message("film_an_uninterrupted_demonstration_from_packing_clothes_to"),
    },
]


def _to_float(val: Any) -> float | None:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        return float(val)
    s = str(val).strip().replace(",", "").replace("$", "").replace("%", "")
    if not s or s.lower() in {"none", "null", "n/a", "-", "—"}:
        return None
    try:
        return float(s)
    except ValueError:
        return None


def _to_int(val: Any) -> int | None:
    f = _to_float(val)
    return int(round(f)) if f is not None else None


def _clean_str(val: Any) -> str:
    if isinstance(val, ReportText):
        return val
    return re.sub(r"\s+", " ", str(val or "")).strip()


_DOMAIN_CODE_TO_MP: dict[str, str] = {
    "com": "US",
    "us": "US",
    "amazon.com": "US",
    "co.uk": "UK",
    "uk": "UK",
    "amazon.co.uk": "UK",
    "de": "DE",
    "amazon.de": "DE",
    "fr": "FR",
    "amazon.fr": "FR",
    "co.jp": "JP",
    "jp": "JP",
    "amazon.co.jp": "JP",
    "ca": "CA",
    "amazon.ca": "CA",
    "it": "IT",
    "amazon.it": "IT",
    "es": "ES",
    "amazon.es": "ES",
}


def _norm_mp_code(raw: Any, domain_code: Any = "") -> str:
    val = _clean_str(raw).lower()
    if val in _DOMAIN_CODE_TO_MP:
        return _DOMAIN_CODE_TO_MP[val]
    if val:
        return val.upper()
    dc = _clean_str(domain_code).lower()
    return _DOMAIN_CODE_TO_MP.get(dc, dc.upper() if dc else "")


def _unwrap_linkfox_envelope(data: Any) -> tuple[Any, str | None]:
    """Unwrap nested Linkfox envelopes (e.g. `response.data.data` or `data.data`) and surface non-200 errcode."""
    cur = data
    err_reason: str | None = None
    for _ in range(3):
        if not isinstance(cur, dict):
            break
        if "errcode" in cur and cur.get("errcode") is not None:
            ec = _clean_str(cur.get("errcode"))
            if ec not in {"200", "0"}:
                msg = _clean_str(cur.get("errmsg") or cur.get("message") or cur.get("msg"))
                err_reason = f"errcode={ec}" + (f" ({msg})" if msg else "")
        if isinstance(cur.get("response"), dict) and "data" in cur["response"]:
            cur = cur["response"]["data"]
            continue
        if isinstance(cur.get("data"), dict) and any(
            k in cur["data"] for k in ("data", "list", "items", "records", "reviews", "keywords", "nicheList", "nicheInfo", "errcode")
        ):
            cur = cur["data"]
            continue
        break
    return cur, err_reason


def _parse_review_rating(val: Any) -> float | None:
    """Parse numeric rating OR Amazon/Linkfox strings like '1.0 out of 5 stars'."""
    f = _to_float(val)
    if f is not None:
        return f
    s = _clean_str(val)
    if not s:
        return None
    m = re.search(r"(\d+(?:\.\d+)?)\s*(?:out\s+of\s+5|/\s*5|颗星|stars?)", s, re.I)
    if m:
        try:
            return float(m.group(1))
        except ValueError:
            return None
    return None


_MONTH_MAP: dict[str, int] = {
    "january": 1, "jan": 1, "february": 2, "feb": 2, "march": 3, "mar": 3,
    "april": 4, "apr": 4, "may": 5, "june": 6, "jun": 6, "july": 7, "jul": 7,
    "august": 8, "aug": 8, "september": 9, "sep": 9, "sept": 9,
    "october": 10, "oct": 10, "november": 11, "nov": 11, "december": 12, "dec": 12,
}


def _parse_review_date_iso(val: Any) -> str | None:
    """Normalize English/CN/slash/ISO review dates (e.g. 'November 12, 2026', 'Nov. 3, 2026', 'Reviewed in ... on October 3, 2026') to 'YYYY-MM-DD'."""
    s = _clean_str(val)
    if not s:
        return None
    m_iso = re.search(r"(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})", s)
    if m_iso:
        y, mo, d = int(m_iso.group(1)), int(m_iso.group(2)), int(m_iso.group(3))
        if 1 <= mo <= 12 and 1 <= d <= 31:
            return f"{y:04d}-{mo:02d}-{d:02d}"
    m_en = re.search(r"\b([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})\b", s)
    if m_en and m_en.group(1).lower() in _MONTH_MAP:
        return f"{int(m_en.group(3)):04d}-{_MONTH_MAP[m_en.group(1).lower()]:02d}-{int(m_en.group(2)):02d}"
    m_dmy = re.search(r"\b(\d{1,2})\s+([A-Za-z]+)\.?,?\s+(\d{4})\b", s)
    if m_dmy and m_dmy.group(2).lower() in _MONTH_MAP:
        return f"{int(m_dmy.group(3)):04d}-{_MONTH_MAP[m_dmy.group(2).lower()]:02d}-{int(m_dmy.group(1)):02d}"
    return None


def _parse_review_date(val: Any) -> str:
    """Return ISO 'YYYY-MM-DD' when parseable, else cleaned raw string."""
    iso = _parse_review_date_iso(val)
    return iso if iso else _clean_str(val)


def _extract_1688_field(item: dict[str, Any], *keys: str) -> Any:
    """Read direct fields OR 1688 search nested `fields.<key>.value`."""
    fields = item.get("fields") if isinstance(item.get("fields"), dict) else {}
    for k in keys:
        if item.get(k) is not None:
            return item[k]
        fv = fields.get(k)
        if isinstance(fv, dict) and fv.get("value") is not None:
            return fv["value"]
        if fv is not None and not isinstance(fv, dict):
            return fv
    return None


def _extract_1688_offer_id(item: dict[str, Any], fallback: str) -> str:
    direct = _clean_str(_extract_1688_field(item, "offer_id", "offerId", "supplier_sku_id", "id"))
    if direct:
        return direct
    key_str = _clean_str(item.get("key"))
    if key_str and ":" in key_str:
        # e.g. "alibaba-1688:CN:839102948123"
        tail = key_str.rsplit(":", 1)[-1].strip()
        if tail:
            return tail
    return fallback


def _is_standalone_pump_quote(spec_text: str, component_scope: str) -> bool:
    """Detect standalone pump quotes that must NOT be substituted for a full bag+pump kit."""
    scope = component_scope.strip().lower()
    if scope in {"pump_only", "pump", "accessory_only", "standalone_pump"}:
        return True
    if scope in {"full_kit", "bag_and_pump", "complete_set"}:
        return False
    low = spec_text.lower()
    has_pump = bool(re.search(r"(抽气泵|真空泵|电动泵|无线泵|气泵|电泵|air\s*pump|vacuum\s*pump|electric\s*pump|cordless\s*pump)", low))
    has_bag_or_set = bool(re.search(r"(压缩袋|真空袋|收纳袋|储物袋|衣物袋|袋|套装|整套|套组|bag|bags|pouch|cube|cubes|kit|combo|\bset\b)", low))
    return has_pump and not has_bag_or_set


def parse_weight_to_kg(weight_text: Any, unit_hint: str = "") -> float | None:
    """Convert Amazon packageWeight text (e.g. '2.49 pounds', '1.15 kg', '14 oz') to kg."""
    if weight_text is None:
        return None
    if isinstance(weight_text, (int, float)):
        u = unit_hint.strip().lower()
        v = float(weight_text)
        if v <= 0:
            return None
        if u in {"lb", "lbs", "pound", "pounds"}:
            return round(v * LB_TO_KG, 4)
        if u in {"oz", "ounce", "ounces"}:
            return round(v * OZ_TO_KG, 4)
        if u in {"g", "gram", "grams"}:
            return round(v / 1000.0, 4)
        if u in {"kg", "kilogram", "kilograms"}:
            return round(v, 4)
        return None
    s = _clean_str(weight_text).lower()
    if not s:
        return None
    m = re.search(r"(\d+(?:\.\d+)?)\s*(kg|kilograms?|g|grams?|lb|lbs|pounds?|oz|ounces?)\b", s)
    if not m:
        if unit_hint:
            num = _to_float(s)
            return parse_weight_to_kg(num, unit_hint)
        return None
    val = float(m.group(1))
    unit = m.group(2)
    if val <= 0:
        return None
    if unit.startswith("kg") or unit.startswith("kilogram"):
        return round(val, 4)
    if unit in {"g", "gram", "grams"}:
        return round(val / 1000.0, 4)
    if unit.startswith("lb") or unit.startswith("pound"):
        return round(val * LB_TO_KG, 4)
    if unit.startswith("oz") or unit.startswith("ounce"):
        return round(val * OZ_TO_KG, 4)
    return None


def _extract_calls_or_root(payload: Any) -> list[dict[str, Any]]:
    if isinstance(payload, dict) and isinstance(payload.get("calls"), list):
        return [c for c in payload["calls"] if isinstance(c, dict) and c.get("ok") is not False]
    if isinstance(payload, dict) and isinstance(payload.get("response"), dict) and isinstance(payload["response"].get("results"), list):
        return [
            {"tool": r.get("tool", ""), "ok": bool(r.get("successful", True)), "data": r.get("data"), "arguments": r.get("arguments")}
            for r in payload["response"]["results"]
            if isinstance(r, dict) and r.get("successful", True)
        ]
    return [{"tool": "", "ok": True, "data": payload}]


def resolve_target_skus(
    metrics: dict[str, Any],
    top100_47col: list[dict[str, Any]],
    assumptions: dict[str, Any] | None = None,
    explicit_target_asins: list[str] | None = None,
    explicit_contrast_asin: str = "",
) -> list[dict[str, Any]]:
    """Resolve the Stage-2 target SKUs: 2 same-band/same-spec primary benchmarks + optional high-price contrast."""
    row_by_asin = {_clean_str(r.get("ASIN")).upper(): r for r in top100_47col if _clean_str(r.get("ASIN"))}
    bp = metrics.get("benchmark_pair") or {}
    mp = _clean_str(metrics.get("marketplace") or "US").upper()
    snap_months = metrics.get("snapshot_months") or []
    snap_month = snap_months[0] if snap_months else ""

    def _from_row(asin: str, role: str, is_optional: bool, bench_meta: dict[str, Any] | None = None) -> dict[str, Any]:
        a_up = asin.upper()
        r = row_by_asin.get(a_up) or {}
        b = bench_meta or {}
        cur_p = _to_float(r.get("当前售价")) if r else _to_float(b.get("price_usd"))
        avg_p = _to_float(r.get("averagePrice")) if r else _to_float(b.get("average_price_usd"))
        fba = _to_float(r.get("FBA配送费")) if r else _to_float(b.get("fba_fee"))
        w_val = r.get("包装重量") if r else None
        w_unit = _clean_str(r.get("重量单位")) if r else ""
        weight_kg = parse_weight_to_kg(w_val, w_unit) or parse_weight_to_kg(b.get("package_weight"))
        weight_display = f"{w_val} {w_unit}".strip() if w_val else _clean_str(b.get("package_weight"))
        m_units = _to_int(r.get("月销量(精灵估算)")) or _to_int(b.get("monthly_units"))
        m_rev = _to_float(r.get("近30天月销售额")) or _to_float(b.get("monthly_revenue_usd"))
        implied_p = round(m_rev / m_units, 2) if (m_rev is not None and m_units is not None and m_units > 0 and m_rev > 0) else None
        return {
            "asin": a_up,
            "role": role,
            "is_optional_contrast": is_optional,
            "brand": _clean_str(r.get("品牌") or b.get("brand") or message("brand_unspecified")),
            "title": _clean_str(r.get("标题") or b.get("title")),
            "sku": _clean_str(r.get("sku")),
            "track_id": _clean_str(b.get("track_id")),
            "track_name": _clean_str(b.get("track_name")),
            "frozen_rank": _to_int(r.get("销量排名")) or _to_int(b.get("frozen_rank")),
            "snapshot_price_usd": cur_p,
            "average_price_usd": avg_p,
            "implied_realized_price_usd": implied_p,
            "fba_fee_usd": fba,
            "platform_gross_margin_pct": _to_float(r.get("毛利率")) if r else _to_float(b.get("platform_gross_margin_pct")),
            "package_weight_raw": weight_display,
            "package_weight_kg": weight_kg,
            "package_dimensions_raw": _clean_str(r.get("包装尺寸")),
            "package_dimension_type": _clean_str(r.get("尺寸类型")),
            "pack_size": _to_int(b.get("pack_size")),
            "monthly_units": m_units,
            "monthly_revenue_usd": m_rev,
            "rating": _to_float(r.get("星级")) or _to_float(b.get("rating")),
            "ratings_count": _to_int(r.get("评论数")) or _to_int(b.get("ratings_count")),
            "bsr": _to_int(r.get("大类BSR")) or _to_int(b.get("bsr")),
            "marketplace": mp,
            "snapshot_month": _clean_str(r.get("dataSnapshotMonth") or snap_month),
            "node_leaf": _clean_str(r.get("BS节点")),
        }

    # Allow explicit override from CLI or merchant_assumptions
    req_targets = [a.strip().upper() for a in (explicit_target_asins or []) if a.strip()]
    if not req_targets and isinstance(assumptions, dict) and isinstance(assumptions.get("target_asins"), list):
        req_targets = [str(a).strip().upper() for a in assumptions["target_asins"] if str(a).strip()]
    req_contrast = explicit_contrast_asin.strip().upper()
    if not req_contrast and isinstance(assumptions, dict) and assumptions.get("optional_contrast_asin"):
        req_contrast = str(assumptions["optional_contrast_asin"]).strip().upper()

    skus: list[dict[str, Any]] = []
    seen: set[str] = set()
    if req_targets:
        for idx, a in enumerate(req_targets[:2], 1):
            role = message("core_price_band_benchmark_a") if idx == 1 else message("comparable_specification_benchmark_b")
            skus.append(_from_row(a, role, False))
            seen.add(a)
        if req_contrast and req_contrast not in seen:
            skus.append(_from_row(req_contrast, message("optional_premium_comparison"), True))
            seen.add(req_contrast)
        return skus

    # Default: use Stage-1 benchmark_pair (same-band/same-spec A & B + optional high_ticket_contrast)
    if bp.get("benchmark_a"):
        ba = bp["benchmark_a"]
        skus.append(_from_row(ba["asin"], ba.get("role") or message("core_benchmark_a"), False, ba))
        seen.add(ba["asin"].upper())
    if bp.get("benchmark_b"):
        bb = bp["benchmark_b"]
        if bb["asin"].upper() not in seen:
            skus.append(_from_row(bb["asin"], bb.get("role") or message("comparable_specification_benchmark_b"), False, bb))
            seen.add(bb["asin"].upper())
    hc = bp.get("high_ticket_contrast")
    if req_contrast and req_contrast not in seen:
        skus.append(_from_row(req_contrast, message("optional_premium_comparison"), True))
        seen.add(req_contrast)
    elif isinstance(hc, dict) and hc.get("asin") and hc["asin"].upper() not in seen:
        skus.append(_from_row(hc["asin"], hc.get("role") or message("optional_premium_comparison"), True, hc))
        seen.add(hc["asin"].upper())

    return skus


# =============================================================================
# Stage-2 Manifest Ingestion Loader (strictly bound to run-dir SHA256 files)
# =============================================================================


def load_stage2_inputs(run_dir: Path, manifest: dict[str, Any]) -> dict[str, Any]:
    """Load Stage-2 ingested files from `<run-dir>/raw/` referenced in run-manifest.json."""
    out: dict[str, Any] = {
        "supplier_quotes_files": [],
        "merchant_assumptions": None,
        "merchant_assumptions_file": None,
        "negative_reviews_files": [],
        "keyword_competition_files": [],
        "compliance_checks_files": [],
        "social_feedback_files": [],
        "stage2_ledger": [],
    }
    stage2_names = {
        "supplier_quotes",
        "merchant_assumptions",
        "negative_reviews",
        "keyword_competition",
        "compliance_checks",
        "social_feedback",
    }
    for item in manifest.get("ingested_files") or []:
        st = item.get("stage")
        if st not in stage2_names:
            continue
        rel = item.get("relative_path", "")
        fpath = run_dir / rel
        if not fpath.exists():
            raise FileNotFoundError(f"Manifest references missing Stage-2 file: {rel}")
        actual_sha = hashlib.sha256(fpath.read_bytes()).hexdigest()
        expected_sha = item.get("sha256")
        if expected_sha and actual_sha != expected_sha:
            raise ValueError(f"SHA256 mismatch for Stage-2 file {rel}")
        payload = json.loads(fpath.read_text(encoding="utf-8"))
        entry = {
            "stage": st,
            "relative_path": rel,
            "source_origin": item.get("source_origin", ""),
            "sha256": actual_sha,
            "ingested_at_utc": item.get("ingested_at_utc", ""),
            "call_count": item.get("call_count", 0),
            "reported_cost_usd": item.get("reported_cost_usd", 0.0),
            "meta": item.get("meta") or {},
            "payload": payload,
        }
        out["stage2_ledger"].append(
            {
                "stage": st,
                "file": rel,
                "source_origin": item.get("source_origin", ""),
                "sha256": actual_sha,
                "ingested_at_utc": item.get("ingested_at_utc", ""),
                "call_count": item.get("call_count", 0),
                "reported_cost_usd": item.get("reported_cost_usd", 0.0),
            }
        )
        if st == "merchant_assumptions":
            # Support wrapped {data: {...}} or direct dict
            calls = _extract_calls_or_root(payload)
            data = calls[0].get("data") if calls and isinstance(calls[0].get("data"), dict) else payload
            if isinstance(data, dict):
                out["merchant_assumptions"] = data
                out["merchant_assumptions_file"] = rel
        elif st == "supplier_quotes":
            out["supplier_quotes_files"].append(entry)
        elif st == "negative_reviews":
            out["negative_reviews_files"].append(entry)
        elif st == "keyword_competition":
            out["keyword_competition_files"].append(entry)
        elif st == "compliance_checks":
            out["compliance_checks_files"].append(entry)
        elif st == "social_feedback":
            out["social_feedback_files"].append(entry)
    return out


# =============================================================================
# Module 1: Per-SKU Sourcing Quote Matching, Unit Economics & Breakeven Math
# =============================================================================


def _infer_currency_from_source(
    raw_currency: Any,
    raw_price_val: Any,
    q: dict[str, Any],
    call_tool: str,
) -> tuple[str, str]:
    """Never silently default to CNY: require explicit currency OR deterministic source constraint."""
    cur = _clean_str(raw_currency).upper()
    if cur == "RMB":
        cur = "CNY"
    if cur in {"CNY", "USD", "EUR", "GBP", "JPY", "CAD"}:
        return cur, "explicit"
    if cur:
        return cur, "explicit"
    # Deterministic provenance constraints only:
    key_str = _clean_str(q.get("key")).lower()
    if key_str.startswith("alibaba-1688:cn:") or "alibaba_1688" in call_tool.lower():
        return "CNY", "inferred_from_1688_cn_source"
    price_text = str(raw_price_val or "")
    if "¥" in price_text or "￥" in price_text or re.search(r"\b(cny|rmb)\b", price_text, re.I):
        return "CNY", "inferred_from_price_symbol"
    if "$" in price_text or re.search(r"\busd\b", price_text, re.I):
        return "USD", "inferred_from_price_symbol"
    return "", "missing"


def _normalize_supplier_quotes(
    quote_files: list[dict[str, Any]],
    target_skus: list[dict[str, Any]],
    run_marketplace: str,
    run_keyword: str,
) -> tuple[dict[str, list[dict[str, Any]]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Normalize and strictly validate supplier quotes.

    Returns `(confirmed_by_asin, candidate_or_dropship, rejected)`:
    - NEVER defaults `spec_match_status` to `"matched"`, `price_unit` to `"per_set"`, or `currency` to `"CNY"` without source constraint.
    - Separates candidate / dropship / sample / unconfirmed-MOQ quotes (e.g., 1688 single-piece dropship) from confirmed bulk tier COGS.
    - Rejects standalone pump quotes for bag+pump kits and multi-SKU unpinned listings.
    """
    target_by_asin = {s["asin"]: s for s in target_skus}
    target_asins = set(target_by_asin.keys())
    matched_by_asin: dict[str, list[dict[str, Any]]] = defaultdict(list)
    candidate_or_dropship: list[dict[str, Any]] = []
    rejected: list[dict[str, Any]] = []

    for fentry in quote_files:
        rel = fentry["relative_path"]
        src_origin = fentry.get("source_origin", "")
        meta = fentry.get("meta") or {}
        for call in _extract_calls_or_root(fentry["payload"]):
            call_tool = _clean_str(call.get("tool"))
            data, biz_err = _unwrap_linkfox_envelope(call.get("data"))
            if biz_err:
                rejected.append({"file": rel, "source_origin": src_origin, "offer_id": "N/A", "supplier": message("data_provider"), "target_asin": message("unassigned"), "spec_match_status": "error", "reason": message("provider_error", biz_err)})
                continue
            raw_quotes: list[dict[str, Any]] = []
            if isinstance(data, dict):
                if isinstance(data.get("quotes"), list):
                    raw_quotes = [q for q in data["quotes"] if isinstance(q, dict)]
                elif isinstance(data.get("offers"), list):
                    raw_quotes = [q for q in data["offers"] if isinstance(q, dict)]
                elif isinstance(data.get("listings"), list):
                    raw_quotes = [q for q in data["listings"] if isinstance(q, dict)]
                elif isinstance(data.get("items"), list):
                    raw_quotes = [q for q in data["items"] if isinstance(q, dict)]
                elif isinstance(data.get("products"), list):
                    raw_quotes = [q for q in data["products"] if isinstance(q, dict)]
                elif isinstance(data.get("data"), list):
                    raw_quotes = [q for q in data["data"] if isinstance(q, dict)]
                elif "unit_price" in data or "price" in data or "price_tiers" in data or "priceRanges" in data or "fields" in data or "sku_options" in data or "skus" in data:
                    raw_quotes = [data]
            elif isinstance(data, list):
                raw_quotes = [q for q in data if isinstance(q, dict)]

            for idx, q in enumerate(raw_quotes):
                t_asin = _clean_str(q.get("target_asin") or meta.get("target_asin")).upper()
                q_mp = _norm_mp_code(q.get("marketplace") or meta.get("marketplace") or run_marketplace, q.get("domainCode"))
                # NEVER silently default spec_match_status to "matched"!
                spec_status = _clean_str(q.get("spec_match_status")).lower() or "unverified"
                q_cat = _clean_str(q.get("category_keyword") or "").lower()
                offer_id = _extract_1688_offer_id(q, f"quote-{idx + 1}")
                supplier = _clean_str(_extract_1688_field(q, "supplier_name", "companyName", "supplier", "shopName") or message("supplier_unspecified"))
                raw_price_val = _extract_1688_field(q, "unit_price", "price")
                unit_price = _to_float(raw_price_val)
                moq = _to_int(_extract_1688_field(q, "moq", "minOrderQuantity", "min_order_quantity"))
                tier_basis = ""
                raw_tiers = q.get("price_tiers") or q.get("priceRanges") or q.get("skuPriceRanges")
                if unit_price is None and isinstance(raw_tiers, list):
                    parsed_tiers: list[tuple[int, float]] = []
                    for tr in raw_tiers:
                        if not isinstance(tr, dict):
                            continue
                        tp = _to_float(tr.get("price") if tr.get("price") is not None else tr.get("unit_price"))
                        tq = _to_int(tr.get("min_qty") if tr.get("min_qty") is not None else (tr.get("startQuantity") if tr.get("startQuantity") is not None else tr.get("moq")))
                        if tp is not None and tp > 0:
                            parsed_tiers.append((tq or 1, tp))
                    if parsed_tiers:
                        parsed_tiers.sort(key=lambda x: x[0])
                        tier_qty, unit_price = parsed_tiers[0]
                        if moq is None:
                            moq = tier_qty
                        tier_basis = message("tier_price", tier_qty)
                # NEVER silently default currency to CNY without explicit value or deterministic CN/1688 source constraint!
                currency, currency_basis = _infer_currency_from_source(
                    _extract_1688_field(q, "currency"), raw_price_val, q, call_tool
                )
                # NEVER silently default price_unit to "per_set"!
                price_unit = _clean_str(q.get("price_unit")).lower()
                units_per_set = _to_float(q.get("units_per_set"))
                pump_extra = _to_float(q.get("pump_unit_price")) or 0.0
                spec_summary = _clean_str(_extract_1688_field(q, "spec_summary", "sku_spec", "title", "subject"))
                source_url = _clean_str(_extract_1688_field(q, "offer_url", "url", "detailUrl"))
                component_scope = _clean_str(q.get("quote_component_scope") or q.get("component_scope"))
                quote_stage = _clean_str(q.get("quote_stage") or q.get("pricing_basis") or q.get("quote_type")).lower()
                is_dropship_flag = q.get("is_dropship") is True

                def _reject(reason: str) -> None:
                    rejected.append(
                        {
                            "file": rel,
                            "source_origin": src_origin,
                            "offer_id": offer_id,
                            "supplier": supplier,
                            "target_asin": t_asin or message("unassigned"),
                            "spec_match_status": spec_status,
                            "reason": reason,
                        }
                    )

                def _hold_candidate(reason: str, set_price_val: float | None = None) -> None:
                    candidate_or_dropship.append(
                        {
                            "file": rel,
                            "source_origin": src_origin,
                            "offer_id": offer_id,
                            "supplier": supplier,
                            "target_asin": t_asin or message("unassigned"),
                            "spec_summary": spec_summary,
                            "quote_stage": quote_stage or "candidate_unconfirmed_tier",
                            "unit_price_orig": unit_price,
                            "set_price_orig": set_price_val,
                            "currency": currency or message("currency_unspecified"),
                            "price_unit": price_unit or message("unit_unspecified"),
                            "moq": moq,
                            "tier_basis": tier_basis,
                            "reason": reason,
                        }
                    )

                if not t_asin or t_asin not in target_asins:
                    _reject(message("target_asin_is_outside_the_benchmark_set", t_asin or message("empty"), sorted(target_asins)))
                    continue
                if q_mp and q_mp != run_marketplace:
                    _reject(message("quote_marketplace_differs_from_research_marketplace", q_mp, run_marketplace))
                    continue
                if spec_status != "matched":
                    _reject(message("specification_status_a_confirmed_match_is_required_before", spec_status))
                    continue
                # Guard: multi-SKU 1688 listing without pinning a single matched SKU price
                multi_skus = q.get("sku_options") or q.get("skus")
                if isinstance(multi_skus, list) and len(multi_skus) > 1 and unit_price is None:
                    _reject(message("this_1688_listing_has_multiple_skus_verify_the"))
                    continue
                # Guard: standalone pump quote MUST NEVER be used as a full bag+pump kit quote!
                target_morph = _detect_sku_morphology(target_by_asin[t_asin])
                if target_morph.get("is_plastic_bag") and _is_standalone_pump_quote(spec_summary, component_scope):
                    _reject(message("a_pump_only_quote_can_supply_pump_unit"))
                    continue
                if q_cat and run_keyword and q_cat != run_keyword.strip().lower():
                    kw_tokens = set(re.findall(r"[a-z0-9]+", run_keyword.lower()))
                    cat_tokens = set(re.findall(r"[a-z0-9]+", q_cat))
                    if kw_tokens and cat_tokens and not (kw_tokens & cat_tokens):
                        _reject(message("quoted_category_does_not_match_the_search", q_cat, run_keyword))
                        continue
                if unit_price is None or unit_price <= 0:
                    _reject(message("a_positive_unit_price_is_required"))
                    continue
                if not currency:
                    _reject(message("currency_missing_the_source_gives_no_basis_for"))
                    continue
                if not price_unit:
                    _reject(message("specify_price_unit_as_per_set_or_per"))
                    continue
                if price_unit not in {"per_set", "per_piece"}:
                    _reject(message("unsupported_price_unit_use_per_set_or_per", price_unit))
                    continue
                if price_unit == "per_piece":
                    if units_per_set is None or units_per_set <= 0:
                        _reject(message("a_per_piece_quote_requires_units_per_set"))
                        continue
                    set_price_orig = round(unit_price * units_per_set + pump_extra, 4)
                else:
                    set_price_orig = round(unit_price + pump_extra, 4)

                # Separate candidate / dropship / sample / unconfirmed-MOQ quotes from confirmed bulk procurement cost!
                is_confirmed_bulk = quote_stage in {"confirmed_bulk", "confirmed_tier", "bulk_tier", "factory_confirmed"}
                is_non_bulk_stage = quote_stage in {"dropship", "one_piece_dropship", "sample", "retail_sample", "candidate", "listing_sku", "reference"}
                text_looks_dropship = bool(re.search(r"(一件代发|代发|dropship|拿样|零售试样|散批价)", spec_summary, re.I))
                if is_dropship_flag or is_non_bulk_stage or (text_looks_dropship and not is_confirmed_bulk):
                    _hold_candidate(
                        message("indicative_sample_or_dropship_price_quote_stage_excluded", quote_stage or 'dropship/sample'),
                        set_price_orig,
                    )
                    continue
                if (moq is None or moq <= 2) and not is_confirmed_bulk:
                    _hold_candidate(
                        message("confirm_the_bulk_price_tier_and_moq_currently", moq if moq is not None else message("unspecified")),
                        set_price_orig,
                    )
                    continue

                matched_by_asin[t_asin].append(
                    {
                        "offer_id": offer_id,
                        "supplier": supplier,
                        "target_asin": t_asin,
                        "spec_match_status": "matched",
                        "quote_stage": quote_stage or "confirmed_tier",
                        "spec_summary": spec_summary,
                        "unit_price_orig": unit_price,
                        "price_unit": price_unit,
                        "units_per_set": units_per_set if price_unit == "per_piece" else 1,
                        "pump_unit_price_orig": pump_extra,
                        "set_price_orig": set_price_orig,
                        "currency": currency,
                        "currency_basis": currency_basis,
                        "moq": moq,
                        "tier_basis": tier_basis,
                        "source_tool": call_tool or rel,
                        "source_origin": src_origin,
                        "fx_rate_override": _to_float(q.get("fx_rate_cny_per_usd")),
                        "freight_per_unit_usd_override": _to_float(q.get("freight_per_unit_usd")),
                        "source_file": rel,
                        "source_url": source_url,
                        "quoted_at": _clean_str(q.get("quoted_at") or fentry.get("ingested_at_utc")),
                    }
                )
    return matched_by_asin, candidate_or_dropship, rejected


def _analyze_fba_packaging_tip(
    weight_kg: float | None,
    dim_raw: str,
    dim_type: str,
) -> dict[str, Any]:
    """Check US FBA weight-tier boundaries and dimensional weight to surface actionable packaging-savings hints."""
    tips: list[str] = []
    near_weight_boundary = False
    shave_grams: int | None = None
    target_tier_lb: float | None = None
    dim_weight_lb: float | None = None

    weight_lb = round(weight_kg / LB_TO_KG, 3) if (weight_kg is not None and weight_kg > 0) else None
    if weight_lb is not None:
        # Amazon US standard-size FBA weight boundaries (lb): 0.25..3.0 lb tiers
        boundaries_lb = (0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0, 2.25, 2.5, 2.75, 3.0)
        for b in boundaries_lb:
            diff_lb = weight_lb - b
            if 0.01 <= diff_lb <= 0.25 and (diff_lb / b) <= 0.18:
                near_weight_boundary = True
                target_tier_lb = b
                shave_grams = int(math.ceil(diff_lb * 453.592))
                tips.append(
                    message("at_lb_kg_the_package_is_just_above", weight_lb, weight_kg, b, shave_grams)
                )
                break

    # Parse 3D dimensions if present (inches or cm)
    dims_in: list[float] | None = None
    if dim_raw:
        nums = [float(x) for x in re.findall(r"\d+(?:\.\d+)?", dim_raw)]
        if len(nums) >= 3:
            d3 = sorted(nums[:3], reverse=True)
            if re.search(r"\bcm\b|厘米", dim_raw, re.I):
                dims_in = [round(x / 2.54, 2) for x in d3]
            else:
                dims_in = [round(x, 2) for x in d3]
            dim_weight_lb = round((dims_in[0] * dims_in[1] * dims_in[2]) / 139.0, 2)
            if dims_in[0] > 18.0 or dims_in[1] > 14.0 or dims_in[2] > 8.0:
                tips.append(
                    message("the_box_in_reaches_the_large_standard_size", dims_in[0], dims_in[1], dims_in[2])
                )
            elif weight_lb is not None and dim_weight_lb > weight_lb * 1.15:
                tips.append(
                    message("dimensional_weight_is_about_lb_above_the_measured", dim_weight_lb, weight_lb)
                )

    if not tips:
        tier_note = message("size_tier", dim_type) if dim_type else ""
        if weight_lb is not None:
            tips.append(
                message("measured_weight_is_about_lb_away_from_the", weight_lb, tier_note)
            )
        else:
            tips.append(message("measure_the_packed_weight_and_box_dimensions_to"))

    return {
        "weight_lb": weight_lb,
        "dim_weight_lb": dim_weight_lb,
        "near_weight_boundary": near_weight_boundary,
        "target_tier_lb": target_tier_lb,
        "shave_grams": shave_grams,
        "dimension_type": dim_type,
        "tip_zh": join_messages(message("clause_separator"), tips),
    }


def _resolve_scenarios(assumptions: dict[str, Any]) -> tuple[dict[str, dict[str, float | None]], list[str]]:
    """Build explicit Conservative / Neutral / Optimistic parameters from merchant assumptions without fabricating."""
    missing: list[str] = []
    explicit_sc = assumptions.get("scenarios") if isinstance(assumptions.get("scenarios"), dict) else {}

    neutral_ad = _to_float((explicit_sc.get("neutral") or {}).get("ad_acos_pct"))
    if neutral_ad is None:
        neutral_ad = _to_float(assumptions.get("ad_acos_pct"))
    neutral_ret = _to_float((explicit_sc.get("neutral") or {}).get("return_loss_pct"))
    if neutral_ret is None:
        neutral_ret = _to_float(assumptions.get("return_loss_pct"))
    neutral_stor = _to_float((explicit_sc.get("neutral") or {}).get("storage_pct"))
    if neutral_stor is None:
        neutral_stor = _to_float(assumptions.get("storage_pct"))
    neutral_stor_fixed = _to_float(assumptions.get("storage_per_unit_usd"))

    if neutral_ad is None:
        missing.append(message("ad_acos_pct_base_case_ad_cost_as"))
    if neutral_ret is None:
        missing.append(message("return_loss_pct_return_losses_as_a_share"))
    if neutral_stor is None and neutral_stor_fixed is None:
        missing.append(message("storage_pct_or_storage_per_unit_usd_storage"))

    def _sc(name: str, ad_delta: float, ret_delta: float, cogs_mult_default: float) -> dict[str, float | None]:
        raw = explicit_sc.get(name) if isinstance(explicit_sc.get(name), dict) else {}
        ad = _to_float(raw.get("ad_acos_pct"))
        if ad is None and neutral_ad is not None:
            ad = round(max(0.0, neutral_ad + ad_delta), 2)
        ret = _to_float(raw.get("return_loss_pct"))
        if ret is None and neutral_ret is not None:
            ret = round(max(0.0, neutral_ret + ret_delta), 2)
        stor = _to_float(raw.get("storage_pct"))
        if stor is None:
            stor = neutral_stor
        stor_fixed = _to_float(raw.get("storage_per_unit_usd"))
        if stor_fixed is None:
            stor_fixed = neutral_stor_fixed
        cmult = _to_float(raw.get("cogs_multiplier"))
        if cmult is None:
            cmult = cogs_mult_default
        return {
            "ad_acos_pct": ad,
            "return_loss_pct": ret,
            "storage_pct": stor,
            "storage_per_unit_usd": stor_fixed,
            "cogs_multiplier": cmult,
        }

    scenarios = {
        "conservative": _sc("conservative", +5.0, +2.0, 1.05),
        "neutral": _sc("neutral", 0.0, 0.0, 1.00),
        "optimistic": _sc("optimistic", -5.0, -1.5, 0.95),
    }
    return scenarios, missing


def _positive_fx_rate(value: Any) -> float | None:
    rate = _to_float(value)
    return rate if rate is not None and math.isfinite(rate) and rate > 0 else None


def _select_supplier_quote(
    quotes: list[dict[str, Any]], fx_rate: float | None,
) -> tuple[dict[str, Any] | None, float | None, float | None, list[str]]:
    """Compare complete sets in USD, and retain reasons for unmatched currency conversions."""
    comparable = []
    gaps = []
    for quote in quotes:
        rate = _positive_fx_rate(quote["fx_rate_override"]) or fx_rate
        currency = quote["currency"]
        cost = quote["set_price_orig"]
        if currency == "CNY" and rate is not None:
            cost /= rate
        elif currency != "USD":
            required = message("a_valid_fx_rate_cny_per_usd") if currency == "CNY" else message("a_usd_equivalent_quote_for", currency)
            gaps.append(message("quote_requires", quote['offer_id'], currency, quote['source_file'], required))
            continue
        if not math.isfinite(cost) or cost <= 0:
            gaps.append(message("quote_requires_a_valid_complete_set_price", quote['offer_id'], currency, quote['source_file']))
            continue
        comparable.append((cost, quote, rate))

    if not comparable:
        return None, None, fx_rate, gaps
    cost, selected, rate = min(comparable, key=lambda item: (item[0], item[1]["moq"] or math.inf))
    return selected, round(cost, 4), rate, gaps


def compute_sku_economics(
    target_skus: list[dict[str, Any]],
    quote_files: list[dict[str, Any]],
    assumptions: dict[str, Any] | None,
    keyword_summary: dict[str, Any] | None,
    run_marketplace: str,
    run_keyword: str,
) -> dict[str, Any]:
    """Compute per-SKU 3-scenario unit economics, sourcing ceilings, and breakeven ACOS/CPC."""
    assump = assumptions if isinstance(assumptions, dict) else {}
    matched_quotes, candidate_or_dropship_quotes, rejected_quotes = _normalize_supplier_quotes(
        quote_files, target_skus, run_marketplace, run_keyword
    )

    fx_rate = _positive_fx_rate(assump.get("fx_rate_cny_per_usd"))
    freight_per_kg = _to_float(assump.get("freight_per_kg_usd"))
    referral_pct = _to_float(assump.get("referral_fee_pct"))
    target_margin_pct = _to_float(assump.get("target_net_margin_pct"))
    price_basis = _clean_str(assump.get("price_basis") or "average_price").lower()
    sku_overrides = assump.get("sku_overrides") if isinstance(assump.get("sku_overrides"), dict) else {}

    scenarios, scenario_missing = _resolve_scenarios(assump)

    # Extract distinct click-level CVR calibers as EXPLICIT SCENARIO ASSUMPTIONS (NEVER ad actuals!)
    cvr_sources: dict[str, dict[str, Any]] = {}
    kw_calibers = (keyword_summary or {}).get("conversion_calibers") or {}
    if kw_calibers.get("listing_session_cvr_pct") is not None:
        cvr_sources["listing_session_cvr"] = {
            "label": message("listing_session_conversion_scenario_assumption"),
            "cvr_pct": float(kw_calibers["listing_session_cvr_pct"]),
            "source": kw_calibers.get("listing_session_cvr_source") or "keyword_competition",
            "is_ad_actual": False,
        }
    if kw_calibers.get("aba_click_cvr_pct") is not None:
        cvr_sources["aba_click_cvr"] = {
            "label": message("aba_click_conversion_scenario_assumption"),
            "cvr_pct": float(kw_calibers["aba_click_cvr_pct"]),
            "source": kw_calibers.get("aba_click_cvr_source") or "keyword_competition",
            "is_ad_actual": False,
        }
    explicit_cvr = _to_float(assump.get("expected_click_cvr_pct"))
    if explicit_cvr is not None and explicit_cvr > 0:
        cvr_sources["merchant_click_cvr"] = {
            "label": message("seller_assumed_ad_click_conversion"),
            "cvr_pct": explicit_cvr,
            "source": "merchant_assumptions",
            "is_ad_actual": False,
        }

    sku_results: list[dict[str, Any]] = []
    for sku in target_skus:
        asin = sku["asin"]
        ov = sku_overrides.get(asin) if isinstance(sku_overrides.get(asin), dict) else {}

        # Pricing basis: prefer average_price if requested and available, else snapshot_price
        if price_basis == "snapshot_price":
            active_price = sku["snapshot_price_usd"]
            active_price_basis = message("current_listed_price")
        else:
            if sku["average_price_usd"] is not None and sku["average_price_usd"] > 0:
                active_price = sku["average_price_usd"]
                active_price_basis = message("historical_average_averageprice")
            else:
                active_price = sku["snapshot_price_usd"]
                active_price_basis = message("current_price_averageprice_unavailable")
        if _to_float(ov.get("selling_price_usd")) is not None:
            active_price = float(ov["selling_price_usd"])
            active_price_basis = message("seller_s_target_price")

        fba_fee = _to_float(ov.get("fba_fee_usd"))
        fba_source = "merchant_assumptions" if fba_fee is not None else "stage1_47col_csv"
        if fba_fee is None:
            fba_fee = sku["fba_fee_usd"]

        weight_kg = _to_float(ov.get("package_weight_kg"))
        weight_source = "merchant_assumptions" if weight_kg is not None else "stage1_47col_csv"
        if weight_kg is None:
            weight_kg = sku["package_weight_kg"]

        ref_pct = _to_float(ov.get("referral_fee_pct"))
        if ref_pct is None:
            ref_pct = referral_pct
        tgt_margin = _to_float(ov.get("target_net_margin_pct"))
        if tgt_margin is None:
            tgt_margin = target_margin_pct

        quotes = matched_quotes.get(asin) or []
        selected_quote, cogs_usd, eff_fx, quote_gaps = _select_supplier_quote(quotes, fx_rate)

        sku_missing: list[str] = []
        if active_price is None or active_price <= 0:
            sku_missing.append(message("selling_price_usd_target_selling_price_in_usd", asin))
        if ref_pct is None:
            sku_missing.append(message("referral_fee_pct_confirm_the_category_referral_fee", asin))
        if fba_fee is None:
            sku_missing.append(message("fba_fee_usd_measure_dimensions_and_weight_if", asin))
        if tgt_margin is None:
            sku_missing.append(message("target_net_margin_pct_target_net_margin_for", asin))
        for sm in scenario_missing:
            sku_missing.append(message_format("{0}: {1}", asin, sm))

        if not quotes:
            sku_missing.append(message("supplier_quotes_matched_tax_inclusive_quote_unit_and", asin))
        elif selected_quote is None:
            sku_missing.extend(message_format("{0}: {1}", asin, gap) for gap in quote_gaps)

        # Freight normalization
        freight_usd: float | None = _to_float(ov.get("freight_per_unit_usd"))
        freight_basis = message("seller_s_inbound_freight_per_unit")
        if freight_usd is None and selected_quote and selected_quote.get("freight_per_unit_usd_override") is not None:
            freight_usd = float(selected_quote["freight_per_unit_usd_override"])
            freight_basis = message("inbound_freight_per_unit_from_quote")
        if freight_usd is None:
            if freight_per_kg is not None and weight_kg is not None and weight_kg > 0:
                freight_usd = round(freight_per_kg * weight_kg, 4)
                freight_basis = message("packed_weight_kg_kg", weight_kg, freight_per_kg)
            else:
                freight_basis = message("missing")
                if freight_per_kg is None:
                    sku_missing.append(message("freight_per_kg_usd_or_freight_per_unit", asin))
                if weight_kg is None:
                    sku_missing.append(message("package_weight_kg_billable_weight_per_set", asin))

        # Compute 3 scenarios where inputs allow
        scenario_outputs: dict[str, dict[str, Any]] = {}
        for sc_name in ("conservative", "neutral", "optimistic"):
            sc = scenarios[sc_name]
            ref_fee_usd = round(active_price * ref_pct / 100.0, 2) if (active_price and ref_pct is not None) else None
            ret_usd = round(active_price * sc["return_loss_pct"] / 100.0, 2) if (active_price and sc["return_loss_pct"] is not None) else None
            if sc["storage_per_unit_usd"] is not None:
                stor_usd = round(sc["storage_per_unit_usd"], 2)
            elif active_price and sc["storage_pct"] is not None:
                stor_usd = round(active_price * sc["storage_pct"] / 100.0, 2)
            else:
                stor_usd = None
            ad_usd = round(active_price * sc["ad_acos_pct"] / 100.0, 2) if (active_price and sc["ad_acos_pct"] is not None) else None
            sc_cogs = round(cogs_usd * (sc["cogs_multiplier"] or 1.0), 2) if cogs_usd is not None else None
            sc_freight = round(freight_usd, 2) if freight_usd is not None else None

            all_ready = all(
                x is not None for x in (active_price, ref_fee_usd, fba_fee, ret_usd, stor_usd, ad_usd, sc_cogs, sc_freight)
            )
            if all_ready:
                assert active_price is not None and ref_fee_usd is not None and fba_fee is not None
                assert ret_usd is not None and stor_usd is not None and ad_usd is not None
                assert sc_cogs is not None and sc_freight is not None
                pre_ad = round(active_price - ref_fee_usd - fba_fee - ret_usd - stor_usd - sc_cogs - sc_freight, 2)
                net_profit = round(pre_ad - ad_usd, 2)
                net_margin = round(net_profit / active_price * 100.0, 2)
                capital = sc_cogs + sc_freight
                roi = round(net_profit / capital * 100.0, 2) if capital > 0 else None
            else:
                pre_ad = None
                net_profit = None
                net_margin = None
                roi = None

            scenario_outputs[sc_name] = {
                "ad_acos_pct": sc["ad_acos_pct"],
                "return_loss_pct": sc["return_loss_pct"],
                "storage_pct": sc["storage_pct"],
                "storage_per_unit_usd": sc["storage_per_unit_usd"],
                "cogs_multiplier": sc["cogs_multiplier"],
                "cogs_usd": sc_cogs,
                "freight_usd": sc_freight,
                "referral_fee_usd": ref_fee_usd,
                "fba_fee_usd": round(fba_fee, 2) if fba_fee is not None else None,
                "returns_usd": ret_usd,
                "storage_usd": stor_usd,
                "ad_cost_usd": ad_usd,
                "pre_ad_contribution_usd": pre_ad,
                "net_profit_usd": net_profit,
                "net_margin_pct": net_margin,
                "roi_pct": roi,
            }

        # Max acceptable landed cost & sourcing cost ceiling (at neutral scenario + target_net_margin_pct)
        neu = scenario_outputs["neutral"]
        max_landed_cost_usd: float | None = None
        max_acceptable_cogs_usd: float | None = None
        max_acceptable_cogs_cny: float | None = None
        if all(
            x is not None
            for x in (
                active_price,
                neu["referral_fee_usd"],
                fba_fee,
                neu["returns_usd"],
                neu["storage_usd"],
                neu["ad_cost_usd"],
                tgt_margin,
            )
        ):
            assert active_price is not None and fba_fee is not None and tgt_margin is not None
            target_profit_usd = active_price * tgt_margin / 100.0
            max_landed_cost_usd = round(
                active_price
                - neu["referral_fee_usd"]
                - fba_fee
                - neu["returns_usd"]
                - neu["storage_usd"]
                - neu["ad_cost_usd"]
                - target_profit_usd,
                2,
            )
            if freight_usd is not None:
                max_acceptable_cogs_usd = round(max_landed_cost_usd - freight_usd, 2)
                if eff_fx is not None and eff_fx > 0:
                    max_acceptable_cogs_cny = round(max_acceptable_cogs_usd * eff_fx, 2)

        # Breakeven ACOS & per-caliber breakeven CPC (strictly click-level CVR only!)
        breakeven_acos_pct: float | None = None
        if neu["pre_ad_contribution_usd"] is not None and active_price and active_price > 0:
            breakeven_acos_pct = round(neu["pre_ad_contribution_usd"] / active_price * 100.0, 2)

        breakeven_cpc_by_caliber: dict[str, dict[str, Any]] = {}
        for cal_key, cal in cvr_sources.items():
            cvr = cal["cvr_pct"]
            if breakeven_acos_pct is not None and active_price:
                be_cpc = round(max(0.0, (breakeven_acos_pct / 100.0) * active_price * (cvr / 100.0)), 3)
            else:
                be_cpc = None
            breakeven_cpc_by_caliber[cal_key] = {
                "label": cal["label"],
                "cvr_pct": cvr,
                "source": cal["source"],
                "breakeven_cpc_usd": be_cpc,
            }

        # Closed-form breakeven formulas (always returned so missing inputs still yield exact actionable math!)
        p_str = message("usd_amount", active_price) if active_price is not None else message("selling_price_p")
        ref_str = message("fee_and_rate", neu['referral_fee_usd'], ref_pct) if neu["referral_fee_usd"] is not None else message("referral_fee")
        fba_str = message("usd_amount", fba_fee) if fba_fee is not None else message("fba_fee")
        rs_known = (
            message("usd_amount", neu['returns_usd'] + neu['storage_usd'])
            if (neu["returns_usd"] is not None and neu["storage_usd"] is not None)
            else message("returns_and_storage")
        )
        formulas = {
            "net_profit_formula": message("net_profit_per_unit_ads_sourcing_inbound_freight", p_str, ref_str, fba_str, rs_known),
            "max_cogs_formula": (
                message("tax_inclusive_sourcing_ceiling_inbound_freight", max_landed_cost_usd)
                if max_landed_cost_usd is not None and freight_usd is None
                else (
                    message("tax_inclusive_sourcing_ceiling", max_acceptable_cogs_usd)
                    + (message("cny_at", max_acceptable_cogs_cny, eff_fx) if max_acceptable_cogs_cny is not None else "")
                    if max_acceptable_cogs_usd is not None
                    else message("sourcing_ceiling_1_referral_returns_storage_ad_acos", p_str, fba_str)
                )
            ),
            "breakeven_acos_formula": (
                message("breakeven_acos_pre_ad_contribution", breakeven_acos_pct, neu['pre_ad_contribution_usd'], p_str)
                if breakeven_acos_pct is not None
                else message("breakeven_acos_sourcing_inbound_freight", p_str, ref_str, fba_str, rs_known, p_str)
            ),
            "breakeven_cpc_formula": message("breakeven_cpc_breakeven_acos_price_click_conversion_use"),
        }

        # Operational checks: Coupon/promo realized price gap, FBA packaging boundary, return sensitivity, launch capital
        snap_p = sku.get("snapshot_price_usd")
        avg_p = sku.get("average_price_usd")
        impl_p = sku.get("implied_realized_price_usd")
        promo_price_alert: str | None = None
        if snap_p and snap_p > 0:
            lower_ref: tuple[str, float] | None = None
            if impl_p and impl_p > 0 and (snap_p - impl_p) / snap_p >= 0.10:
                lower_ref = (message("implied_30_day_average_price"), impl_p)
            elif avg_p and avg_p > 0 and (snap_p - avg_p) / snap_p >= 0.10:
                lower_ref = (message("historical_average_selling_price"), avg_p)
            if lower_ref is not None:
                gap_pct = round((snap_p - lower_ref[1]) / snap_p * 100.0, 1)
                promo_price_alert = (
                    message("the_is_about_below_the_listed_ongoing_coupons", lower_ref[0], lower_ref[1], snap_p, gap_pct, lower_ref[1])
                )

        fba_packaging_tip = _analyze_fba_packaging_tip(
            weight_kg,
            _clean_str(sku.get("package_dimensions_raw")),
            _clean_str(sku.get("package_dimension_type")),
        )
        return_sensitivity_per_5pp_usd = round(active_price * 0.05, 2) if active_price else None

        # Initial launch capital estimate (strictly from MOQ / explicit initial_order_units + explicit budgets; zero fabrication)
        init_units = _to_int(ov.get("initial_order_units")) or _to_int(assump.get("initial_order_units"))
        init_units_basis = message("seller_s_initial_order_quantity")
        if init_units is None and selected_quote and selected_quote.get("moq"):
            init_units = int(selected_quote["moq"])
            init_units_basis = message("supplier_moq")
        inv_freight_usd: float | None = None
        inv_freight_cny: float | None = None
        if init_units and init_units > 0 and neu["cogs_usd"] is not None and neu["freight_usd"] is not None:
            inv_freight_usd = round(init_units * (neu["cogs_usd"] + neu["freight_usd"]), 2)
            if eff_fx and eff_fx > 0:
                inv_freight_cny = round(inv_freight_usd * eff_fx, 0)
        obs_cpc = keyword_summary.get("primary_cpc_usd")
        ad_test_usd: float | None = None
        if _to_float(assump.get("daily_ad_budget_usd")) is not None and _to_int(assump.get("test_days")) is not None:
            ad_test_usd = round(float(assump["daily_ad_budget_usd"]) * int(assump["test_days"]), 2)
        elif _to_int(assump.get("cold_start_test_clicks")) is not None and obs_cpc is not None:
            ad_test_usd = round(int(assump["cold_start_test_clicks"]) * float(obs_cpc), 2)
        visual_vine_usd = _to_float(assump.get("visual_and_vine_budget_usd"))
        cap_known_parts = [x for x in (inv_freight_usd, ad_test_usd, visual_vine_usd) if x is not None]
        cap_missing: list[str] = []
        if inv_freight_usd is None:
            cap_missing.append(message("initial_inventory_and_freight_order_quantity_purchase_price"))
        if ad_test_usd is None:
            cap_missing.append(message("launch_ad_test_budget"))
        if visual_vine_usd is None:
            cap_missing.append(message("creative_production_and_vine_costs"))
        launch_capital = {
            "initial_units": init_units,
            "initial_units_basis": init_units_basis if init_units else message("not_provided"),
            "inventory_and_freight_usd": inv_freight_usd,
            "inventory_and_freight_cny": inv_freight_cny,
            "ad_test_budget_usd": ad_test_usd,
            "visual_and_vine_budget_usd": visual_vine_usd,
            "known_subtotal_usd": round(sum(cap_known_parts), 2) if cap_known_parts else None,
            "missing_components": cap_missing,
            "formula": message("launch_capital_order_quantity_sourcing_inbound_freight_ad"),
        }

        status = "complete" if not sku_missing else ("partial" if quotes or assump else "missing")
        sku_results.append(
            {
                "asin": asin,
                "role": sku["role"],
                "is_optional_contrast": sku["is_optional_contrast"],
                "brand": sku["brand"],
                "track_name": sku["track_name"],
                "snapshot_price_usd": sku["snapshot_price_usd"],
                "average_price_usd": sku["average_price_usd"],
                "implied_realized_price_usd": impl_p,
                "active_price_usd": active_price,
                "active_price_basis": active_price_basis,
                "fba_fee_usd": round(fba_fee, 2) if fba_fee is not None else None,
                "fba_source": fba_source,
                "package_weight_raw": sku["package_weight_raw"],
                "package_weight_kg": weight_kg,
                "package_dimensions_raw": sku.get("package_dimensions_raw") or "",
                "package_dimension_type": sku.get("package_dimension_type") or "",
                "weight_source": weight_source,
                "referral_fee_pct": ref_pct,
                "target_net_margin_pct": tgt_margin,
                "fx_rate_cny_per_usd": eff_fx,
                "freight_basis": freight_basis,
                "selected_quote": selected_quote,
                "matched_quote_count": len(quotes),
                "quote_comparison_gaps": quote_gaps,
                "scenarios": scenario_outputs,
                "max_landed_cost_usd": max_landed_cost_usd,
                "max_acceptable_cogs_usd": max_acceptable_cogs_usd,
                "max_acceptable_cogs_cny": max_acceptable_cogs_cny,
                "breakeven_acos_pct": breakeven_acos_pct,
                "breakeven_cpc_by_caliber": breakeven_cpc_by_caliber,
                "promo_price_alert": promo_price_alert,
                "fba_packaging_tip": fba_packaging_tip,
                "return_sensitivity_per_5pp_usd": return_sensitivity_per_5pp_usd,
                "launch_capital": launch_capital,
                "formulas": formulas,
                "missing_inputs": sku_missing,
                "status": status,
            }
        )

    return {
        "has_assumptions": bool(assump),
        "price_basis_requested": price_basis,
        "sku_economics": sku_results,
        "candidate_or_dropship_quotes": candidate_or_dropship_quotes,
        "rejected_quotes": rejected_quotes,
    }


# =============================================================================
# Module 2: 1-3★ Real Buyer Reviews Deduplication, Themes & Sample Kill Criteria
# =============================================================================


def _classify_review_themes(text: str) -> list[dict[str, Any]]:
    norm = text.replace("\u2019", "'").replace("\u2018", "'").replace("\u02bc", "'")
    matched: list[dict[str, Any]] = []
    for theme in REVIEW_THEMES:
        if any(re.search(pat, norm, re.I) for pat in theme["patterns"]):
            matched.append(theme)
    return matched


def analyze_negative_reviews(
    target_skus: list[dict[str, Any]],
    review_files: list[dict[str, Any]],
    run_marketplace: str,
) -> dict[str, Any]:
    """Deduplicate real 1-3 star reviews per target ASIN and extract themes, evidence, and kill criteria."""
    target_asins = {s["asin"] for s in target_skus}
    by_asin_dedup: dict[str, dict[str, dict[str, Any]]] = {s["asin"]: {} for s in target_skus}
    raw_returned_counts: Counter[str] = Counter()
    raw_counts: Counter[str] = Counter()
    dup_dropped: Counter[str] = Counter()
    rejected: list[dict[str, Any]] = []

    for fentry in review_files:
        rel = fentry["relative_path"]
        src_origin = fentry.get("source_origin", "")
        meta = fentry.get("meta") or {}
        for call in _extract_calls_or_root(fentry["payload"]):
            unwrapped, biz_err = _unwrap_linkfox_envelope(call.get("data"))
            if biz_err:
                rejected.append({"file": rel, "asin": message("data_provider"), "reason": message("linkfox_error_expected_success_code_200", biz_err)})
                continue
            data = unwrapped
            req_args = call.get("arguments") if isinstance(call.get("arguments"), dict) else {}
            req_body = req_args.get("body") if isinstance(req_args.get("body"), dict) else req_args
            call_asin = _clean_str(
                (data.get("asin") if isinstance(data, dict) else "")
                or req_body.get("asin")
                or meta.get("asin")
            ).upper()
            call_mp = _norm_mp_code(
                (data.get("marketplace") if isinstance(data, dict) else "")
                or req_body.get("marketplace")
                or meta.get("marketplace"),
                (data.get("domainCode") if isinstance(data, dict) else "") or req_body.get("domainCode") or req_body.get("amazonDomain"),
            ) or _extract_call_arg_mp(call) or run_marketplace

            rows: list[dict[str, Any]] = []
            if isinstance(data, dict):
                for key in ("reviews", "items", "list", "records", "data"):
                    if isinstance(data.get(key), list):
                        rows = [r for r in data[key] if isinstance(r, dict)]
                        break
            elif isinstance(data, list):
                rows = [r for r in data if isinstance(r, dict)]

            for r in rows:
                asin = _clean_str(r.get("asin") or call_asin).upper()
                mp = _norm_mp_code(r.get("marketplace"), r.get("domainCode")) or call_mp
                rating_raw = (
                    r.get("rating")
                    if r.get("rating") is not None
                    else (
                        r.get("star")
                        if r.get("star") is not None
                        else (r.get("starRating") if r.get("starRating") is not None else r.get("stars"))
                    )
                )
                rating = _parse_review_rating(rating_raw)
                if mp and mp != run_marketplace:
                    rejected.append({"file": rel, "asin": asin or message("unknown"), "reason": message("review_marketplace_differs_from", mp, run_marketplace)})
                    continue
                if not asin or asin not in target_asins:
                    rejected.append({"file": rel, "asin": asin or message("empty"), "reason": message("review_asin_outside_the_benchmark_set")})
                    continue
                raw_returned_counts[asin] += 1
                if rating is None or rating < 1.0 or rating > 3.0:
                    # Ignore 4-5 star reviews cleanly (actual Linkfox return count may exceed requested star filter)
                    continue

                raw_counts[asin] += 1
                rev_id = _clean_str(r.get("review_id") or r.get("reviewId") or r.get("id"))
                title = _clean_str(r.get("title") or r.get("reviewTitle"))
                body = _clean_str(r.get("body") or r.get("content") or r.get("reviewContent") or r.get("reviewText") or r.get("text"))
                raw_date_val = r.get("date") or r.get("reviewDate") or r.get("created_at")
                rdate_iso = _parse_review_date_iso(raw_date_val)
                rdate = rdate_iso or _clean_str(raw_date_val)
                variant = _clean_str(r.get("variationId") or r.get("variant") or r.get("sku") or r.get("style"))
                review_country = _clean_str(r.get("reviewCountry"))
                verified = r.get("verified_purchase") if "verified_purchase" in r else (r.get("verifiedPurchase") if "verifiedPurchase" in r else r.get("verified"))

                if rev_id:
                    dedup_key = f"id:{rev_id}"
                else:
                    sig = hashlib.sha256(f"{rdate}|{title.lower()}|{body.lower()[:160]}".encode("utf-8")).hexdigest()[:16]
                    dedup_key = f"sig:{sig}"

                if dedup_key in by_asin_dedup[asin]:
                    dup_dropped[asin] += 1
                    continue

                by_asin_dedup[asin][dedup_key] = {
                    "review_id": rev_id or dedup_key,
                    "asin": asin,
                    "rating": int(round(rating)),
                    "date": rdate,
                    "date_iso": rdate_iso,
                    "date_raw": _clean_str(raw_date_val),
                    "title": title,
                    "body": body,
                    "variant": variant,
                    "review_country": review_country,
                    "verified_purchase": verified,
                    "source_file": rel,
                    "source_origin": src_origin,
                }

    per_asin_out: list[dict[str, Any]] = []
    for sku in target_skus:
        asin = sku["asin"]
        revs = list(by_asin_dedup[asin].values())
        n = len(revs)
        star_counts = Counter(r["rating"] for r in revs)
        # Strictly convert English/localized dates to ISO YYYY-MM-DD BEFORE computing chronological min/max range!
        iso_dates = sorted(r["date_iso"] for r in revs if r.get("date_iso"))
        unparsed_dates = [r["date_raw"] for r in revs if r.get("date_raw") and not r.get("date_iso")]
        if iso_dates:
            date_span = f"{iso_dates[0]} ~ {iso_dates[-1]}"
            if unparsed_dates:
                date_span += message("nonstandard_dates_excluded", len(unparsed_dates))
        elif unparsed_dates:
            date_span = message("no_iso_dates_available_original_values", len(unparsed_dates))
        else:
            date_span = message("no_dates_returned")

        theme_hits: dict[str, list[dict[str, Any]]] = defaultdict(list)
        unmatched_revs: list[dict[str, Any]] = []
        for rv in revs:
            combined = f"{rv['title']} {rv['body']}"
            matched = _classify_review_themes(combined)
            if not matched:
                unmatched_revs.append(rv)
            else:
                for t in matched:
                    theme_hits[t["theme_id"]].append(rv)

        theme_rows: list[dict[str, Any]] = []
        theme_by_id = {t["theme_id"]: t for t in REVIEW_THEMES}
        for tid, hit_list in sorted(theme_hits.items(), key=lambda kv: (-len(kv[1]), kv[0])):
            tmeta = theme_by_id[tid]
            ev_samples = []
            for rv in hit_list[:2]:
                snippet = (rv["title"] + " — " + rv["body"]).strip(" —")
                if len(snippet) > 120:
                    snippet = snippet[:117] + "..."
                ev_samples.append(message_format("[{0}|{1}★|{2}] {3}", rv['review_id'], rv['rating'], rv['date'] or message("date_missing"), snippet))
            theme_rows.append(
                {
                    "theme_id": tid,
                    "theme_name": tmeta["theme_name"],
                    "count": len(hit_list),
                    "share_pct": round(len(hit_list) / n * 100.0, 1) if n else 0.0,
                    "evidence_quotes": ev_samples,
                    "inspection_step": tmeta["inspection_step"],
                    "kill_criterion": tmeta["kill_criterion"],
                    "visual_deliverable": tmeta.get("visual_deliverable") or "",
                }
            )
        if unmatched_revs:
            sample = unmatched_revs[0]
            snippet = (sample["title"] + " — " + sample["body"]).strip(" —")[:100]
            theme_rows.append(
                {
                    "theme_id": "other_uncategorized",
                    "theme_name": message("other_complaints"),
                    "count": len(unmatched_revs),
                    "share_pct": round(len(unmatched_revs) / n * 100.0, 1) if n else 0.0,
                    "evidence_quotes": [f"[{sample['review_id']}|{sample['rating']}★] {snippet}"],
                    "inspection_step": message("read_the_review_to_distinguish_a_shipping_incident"),
                    "kill_criterion": message("add_safety_concerns_or_repeated_failures_to_sample"),
                }
            )

        if n == 0:
            sufficiency = "missing"
            note = message("no_verified_1_3_star_review_sample_for")
        elif n < 20:
            sufficiency = "small_sample"
            note = message("small_sample_n_below_20_after_deduplication_treat", n)
        else:
            sufficiency = "sufficient"
            note = message("usable_1_3_star_reviews_from_records_after", n, raw_counts[asin], dup_dropped[asin])

        per_asin_out.append(
            {
                "asin": asin,
                "brand": sku["brand"],
                "role": sku["role"],
                "raw_returned_total": raw_returned_counts[asin],
                "raw_1_3_star_count": raw_counts[asin],
                "deduped_1_3_star_count": n,
                "duplicates_removed": dup_dropped[asin],
                "star_breakdown": {"1": star_counts.get(1, 0), "2": star_counts.get(2, 0), "3": star_counts.get(3, 0)},
                "date_span": date_span,
                "sufficiency": sufficiency,
                "note": note,
                "themes": theme_rows,
            }
        )

    return {
        "per_asin": per_asin_out,
        "rejected_reviews": rejected,
    }


# =============================================================================
# Module 3: Same-Marketplace / Same-Window Keyword ABA/SIF/CPC & Competition
# =============================================================================


_KW_TRACKED_METRICS: tuple[tuple[str, str], ...] = (
    ("search_volume", message("search_volume")),
    ("estimated_weekly_search_volume", message("estimated_weekly_searches")),
    ("aba_rank", message("aba_rank")),
    ("organic_results", message("organic_products")),
    ("sp_ad_slots", message("advertised_products")),
    ("top3_click_share_pct", message("top_three_click_share")),
    ("top5_brand_click_share_pct", message("top_five_brand_click_share")),
    ("ad_share_pct", message("ad_placement_share")),
    ("cpc_low_usd", message("low_cpc")),
    ("cpc_medium_usd", message("median_cpc")),
    ("cpc_high_usd", message("high_cpc")),
    ("cpc_exact_usd", message("exact_match_cpc")),
    ("cpc_broad_usd", message("broad_match_cpc")),
    ("cpc_avg_usd", message("average_cpc")),
    ("niche_category_cvr_pct", message("niche_category_cvr")),
    ("aba_search_cvr_pct", message("aba_search_cvr")),
    ("aba_click_cvr_pct", message("aba_click_cvr")),
    ("listing_session_cvr_pct", message("listing_session_cvr")),
)


def _extract_period_window(obj: Any) -> tuple[str, str, str]:
    """Return `(window, start_date, end_date)` supporting explicit windows and Linkfox SIF `dataPeriodStartDate`/`dataPeriodEndDate`."""
    if not isinstance(obj, dict):
        return "", "", ""
    start = _clean_str(obj.get("dataPeriodStartDate") or obj.get("startDate"))
    end = _clean_str(obj.get("dataPeriodEndDate") or obj.get("endDate"))
    for k in ("window", "data_window", "dataWindow", "snapshotMonth", "dateRange", "period", "statDate"):
        val = _clean_str(obj.get(k))
        if val:
            return val, start, end
    if start and end:
        return f"{start}~{end}", start, end
    return (start or end), start, end


def _extract_call_arg_mp(call: dict[str, Any]) -> str:
    args = call.get("arguments") if isinstance(call.get("arguments"), dict) else {}
    body = args.get("body") if isinstance(args.get("body"), dict) else {}
    for src in (body, args):
        mp = _norm_mp_code(
            src.get("marketplace") or src.get("country") or src.get("site"),
            src.get("domainCode") or src.get("amazonDomain"),
        )
        if mp:
            return mp
    return ""


def _short_tool_label(tool: str) -> str:
    t = tool.lower()
    if "jiimore" in t:
        return message("jiimore")
    if "sif_keywordoverview" in t or "sif" in t:
        return "SIF"
    if "alibaba_1688_l_9fe25e" in t:
        return message("1688_price_tiers")
    if "alibaba_1688_listings" in t:
        return message("1688_search")
    if "amazon_reviews" in t:
        return message("amazon_reviews")
    return tool


def analyze_keyword_competition(
    kw_files: list[dict[str, Any]],
    run_marketplace: str,
    run_keyword: str,
    stage1_snapshot_months: list[str],
    stage1_metrics: dict[str, Any],
) -> dict[str, Any]:
    """Normalize keyword Jiimore/ABA/SIF/CPC/conversion metrics without ever mixing marketplaces, windows, niches, or CVR calibers."""
    rows: list[dict[str, Any]] = []
    rejected: list[dict[str, Any]] = []
    unselected_niche_candidates: list[dict[str, Any]] = []
    windows_seen: set[str] = set()
    stage1_win = stage1_snapshot_months[0] if stage1_snapshot_months else ""
    norm_run_kw = re.sub(r"\s+", " ", run_keyword.strip().lower())

    for fentry in kw_files:
        rel = fentry["relative_path"]
        src_origin = fentry.get("source_origin", "")
        meta = fentry.get("meta") or {}
        sel_niche_id = _clean_str(meta.get("selected_niche_id"))
        sel_niche_name = re.sub(r"\s+", " ", _clean_str(meta.get("selected_niche_name")).lower())
        for call in _extract_calls_or_root(fentry["payload"]):
            unwrapped, biz_err = _unwrap_linkfox_envelope(call.get("data"))
            if biz_err:
                rejected.append({"file": rel, "keyword": message("data_provider"), "reason": message("provider_error_2", biz_err)})
                continue
            data = unwrapped
            call_tool = _clean_str(call.get("tool") or meta.get("source_tool") or rel)
            is_jiimore_call = "jiimore" in call_tool.lower()
            arg_mp = _extract_call_arg_mp(call)
            call_mp = ""
            call_win = ""
            call_start = ""
            call_end = ""
            call_kw = ""
            raw_list: list[dict[str, Any]] = []
            if isinstance(data, dict):
                call_mp = _norm_mp_code(data.get("marketplace") or data.get("country") or data.get("site"), data.get("domainCode")) or arg_mp
                call_win, call_start, call_end = _extract_period_window(data)
                call_kw = _clean_str(data.get("keyword") or data.get("nicheName") or data.get("nicheTitle") or data.get("searchTerm"))
                for key in ("keywords", "rows", "keywordList", "nicheList", "list", "items", "records", "data"):
                    if isinstance(data.get(key), list):
                        raw_list = [k for k in data[key] if isinstance(k, dict)]
                        if key == "nicheList":
                            is_jiimore_call = True
                        break
                if not raw_list and isinstance(data.get("nicheInfo"), list):
                    raw_list = [k for k in data["nicheInfo"] if isinstance(k, dict)]
                    is_jiimore_call = True
                elif not raw_list and isinstance(data.get("nicheInfo"), dict):
                    raw_list = [data["nicheInfo"]]
                    is_jiimore_call = True
                elif not raw_list and (
                    "keyword" in data
                    or "nicheName" in data
                    or "nicheTitle" in data
                    or "aba_rank" in data
                    or "cpc" in data
                    or "cpc_exact_usd" in data
                    or "cpc_avg_usd" in data
                    or "search_volume" in data
                    or "estimatedWeeklySearchVolume" in data
                ):
                    raw_list = [data]
            elif isinstance(data, list):
                call_mp = arg_mp
                raw_list = [k for k in data if isinstance(k, dict)]

            # Guard for Jiimore multi-niche candidate lists: NEVER blindly take row 0!
            is_multi_niche = (
                len(raw_list) > 1
                and (
                    is_jiimore_call
                    or any(isinstance(k, dict) and any(f in k for f in ("nicheId", "niche_id", "nicheName", "nicheTitle")) for k in raw_list)
                )
            )
            selected_indices: set[int] | None = None
            if is_multi_niche:
                explicit_hits = [
                    i
                    for i, k in enumerate(raw_list)
                    if k.get("selected") is True
                    or (sel_niche_id and _clean_str(k.get("nicheId") or k.get("niche_id") or k.get("id")) == sel_niche_id)
                    or (sel_niche_name and re.sub(r"\s+", " ", _clean_str(k.get("nicheName") or k.get("nicheTitle") or k.get("keyword")).lower()) == sel_niche_name)
                ]
                if explicit_hits:
                    selected_indices = set(explicit_hits)
                else:
                    exact_kw_hits = [
                        i
                        for i, k in enumerate(raw_list)
                        if re.sub(r"\s+", " ", _clean_str(k.get("nicheName") or k.get("nicheTitle") or k.get("keyword")).lower()) == norm_run_kw
                    ]
                    if len(exact_kw_hits) == 1:
                        selected_indices = set(exact_kw_hits)
                    else:
                        # Ambiguous multi-niche result: refuse to pick index 0 silently!
                        selected_indices = set()

            for idx, k in enumerate(raw_list):
                kw = _clean_str(k.get("keyword") or k.get("searchTerm") or k.get("nicheName") or k.get("nicheTitle") or call_kw or meta.get("keyword"))
                niche_id = _clean_str(k.get("nicheId") or k.get("niche_id") or (k.get("id") if is_jiimore_call else ""))
                mp = _norm_mp_code(k.get("marketplace") or k.get("country") or k.get("site") or call_mp or meta.get("marketplace"), k.get("domainCode"))
                r_win, r_start, r_end = _extract_period_window(k)
                win = r_win or call_win or _clean_str(meta.get("window"))
                p_start = r_start or call_start
                p_end = r_end or call_end
                source_tool = _clean_str(k.get("source_tool") or call_tool)

                if is_multi_niche and selected_indices is not None and idx not in selected_indices:
                    unselected_niche_candidates.append(
                        {
                            "file": rel,
                            "source_tool": source_tool,
                            "niche_id": niche_id or f"cand-{idx + 1}",
                            "niche_name": kw or message("unnamed_niche"),
                            "window": win or message("period_unspecified"),
                            "reason": message("multiple_jiimore_niches_returned_no_explicit_selection"),
                        }
                    )
                    continue

                if not kw:
                    rejected.append({"file": rel, "keyword": message("empty"), "reason": message("missing_keyword")})
                    continue
                if not mp:
                    rejected.append({"file": rel, "keyword": kw, "reason": message("marketplace_missing_same_market_comparison_unavailable")})
                    continue
                if mp != run_marketplace:
                    rejected.append({"file": rel, "keyword": kw, "reason": message("marketplace_differs_from_cross_market_records_excluded", mp, run_marketplace)})
                    continue
                if not win:
                    rejected.append({"file": rel, "keyword": kw, "reason": message("time_window_missing_e_g_2026_11_or")})
                    continue

                windows_seen.add(win)

                def _first_non_null(obj: dict[str, Any], *keys: str) -> Any:
                    for fk in keys:
                        if obj.get(fk) is not None:
                            return obj.get(fk)
                    return None

                def _norm_pct_ratio(val: Any) -> float | None:
                    f = _to_float(val)
                    if f is None:
                        return None
                    # Jiimore returns decimal ratios like 0.1784 (17.84%) or 0.843 (84.3%); convert (0, 1] to %
                    if 0.0 < f <= 1.0:
                        return round(f * 100.0, 2)
                    return round(f, 2)

                is_jm = is_jiimore_call or ("jiimore" in source_tool.lower())
                # Strictly separated conversion calibers — NEVER treat category/niche CVR as ad CVR!
                niche_cat_cvr = _norm_pct_ratio(
                    _first_non_null(
                        k,
                        "niche_category_cvr_pct",
                        "niche_click_cvr_pct",
                        "category_click_cvr_pct",
                        *(
                            (
                                "clickConversionRate",
                                "quarterConversionRate",
                                "conversionRate",
                                "weekClickConversionRate",
                                "nicheConversionRate",
                            )
                            if is_jm
                            else ()
                        ),
                    )
                )
                aba_search_cvr = _to_float(k.get("aba_search_cvr_pct"))
                # On Jiimore rows, never admit category conversion as ad/click CVR!
                aba_click_cvr = None if is_jm else _to_float(k.get("aba_click_cvr_pct"))
                listing_session_cvr = None if is_jm else _to_float(k.get("listing_session_cvr_pct"))
                # Reject ambiguous bare "cvr_pct" if someone tries to pass an unlabeled conversion rate
                ambiguous_cvr = _to_float(k.get("cvr_pct"))

                # Support nested cpc: { low, medium, high } (real Jiimore/SIF structure) AND flat cpc_*_usd fields
                # NEVER copy cpc_exact_usd into cpc_avg_usd!
                cpc_obj = k.get("cpc") if isinstance(k.get("cpc"), dict) else {}
                cpc_low = _to_float(_first_non_null(k, "cpc_low_usd", "cpcLow") if _first_non_null(k, "cpc_low_usd", "cpcLow") is not None else cpc_obj.get("low"))
                cpc_medium = _to_float(_first_non_null(k, "cpc_medium_usd", "cpcMid", "cpcMedium") if _first_non_null(k, "cpc_medium_usd", "cpcMid", "cpcMedium") is not None else cpc_obj.get("medium"))
                cpc_high = _to_float(_first_non_null(k, "cpc_high_usd", "cpcHigh") if _first_non_null(k, "cpc_high_usd", "cpcHigh") is not None else cpc_obj.get("high"))
                cpc_exact = _to_float(k.get("cpc_exact_usd"))
                cpc_broad = _to_float(k.get("cpc_broad_usd"))
                cpc_avg = _to_float(k.get("cpc_avg_usd"))

                is_explicit_selected_niche = bool(
                    k.get("selected") is True
                    or (sel_niche_id and niche_id == sel_niche_id)
                    or (sel_niche_name and re.sub(r"\s+", " ", kw.lower()) == sel_niche_name)
                )

                est_weekly_sv = _to_int(
                    _first_non_null(
                        k,
                        "estimated_weekly_search_volume",
                        "estimatedWeeklySearchVolume",
                        "weeklySearchVolume",
                        "weekSearchVolume",
                        "searchVolumeWeek",
                        "searchVolume7d",
                        "weekly_search_volume",
                    )
                )
                sv_total = _to_int(
                    _first_non_null(
                        k,
                        "search_volume",
                        "searchVolume",
                        "monthlySearchVolume",
                        "searchVolume30d",
                        "quarterSearchVolume",
                        "searchVolume90d",
                    )
                )
                nat_prod_cnt = _to_int(_first_non_null(k, "organic_results", "naturalSearchProductCount"))
                paid_prod_cnt = _to_int(_first_non_null(k, "sp_ad_slots", "paidAdvertisingProductCount"))
                top5_brand_cs = _norm_pct_ratio(
                    _first_non_null(
                        k,
                        "top5_brand_click_share_pct",
                        "top5BrandsClickShare",
                        "top5BrandClickShare",
                        "brandClickShare",
                    )
                )
                top5_prod_cs = _norm_pct_ratio(
                    _first_non_null(
                        k,
                        "top5_product_click_share_pct",
                        "top5ProductsClickShare",
                        "top5ProductClickShare",
                    )
                )
                top3_cs = _norm_pct_ratio(_first_non_null(k, "top3_click_share_pct", "top3ClickShare"))
                ad_share_val = _norm_pct_ratio(_first_non_null(k, "ad_share_pct", "adShare"))
                niche_acos_pct = _norm_pct_ratio(_first_non_null(k, "niche_acos_pct", "acos", "categoryAcos")) if is_jm else None
                niche_return_rate_pct = _norm_pct_ratio(_first_non_null(k, "niche_return_rate_pct", "returnRate", "annualReturnRate")) if is_jm else None
                niche_avg_price = _to_float(_first_non_null(k, "niche_avg_price_usd", "avgPrice", "averagePrice")) if is_jm else None
                niche_brand_cnt = _to_int(_first_non_null(k, "niche_brand_count", "brandCount", "brandsCount")) if is_jm else None
                niche_prod_cnt = _to_int(_first_non_null(k, "niche_product_count", "productCount", "productsCount")) if is_jm else None

                row: dict[str, Any] = {
                    "keyword": kw,
                    "niche_id": niche_id,
                    "explicit_selected": is_explicit_selected_niche,
                    "marketplace": mp,
                    "window": win,
                    "data_period_start": p_start,
                    "data_period_end": p_end,
                    "window_matches_stage1": (bool(stage1_win) and (stage1_win in win.replace("-", "") or win.replace("-", "") in stage1_win)),
                    "source_tool": source_tool,
                    "source_tool_label": _short_tool_label(source_tool),
                    "source_file": rel,
                    "source_origin": src_origin,
                    "search_volume": sv_total,
                    "estimated_weekly_search_volume": est_weekly_sv,
                    "search_volume_period": _clean_str(k.get("search_volume_period") or win),
                    "aba_rank": _to_int(_first_non_null(k, "aba_rank", "abaRank")),
                    "top3_click_share_pct": top3_cs,
                    "top3_conv_share_pct": _norm_pct_ratio(_first_non_null(k, "top3_conv_share_pct", "top3ConvShare")),
                    "top5_brand_click_share_pct": top5_brand_cs,
                    "top5_product_click_share_pct": top5_prod_cs,
                    "organic_results": nat_prod_cnt,
                    "sp_ad_slots": paid_prod_cnt,
                    "ad_share_pct": ad_share_val,
                    "supply_demand_ratio": _to_float(_first_non_null(k, "supply_demand_ratio", "supplyDemandRatio")),
                    "cpc_low_usd": cpc_low,
                    "cpc_medium_usd": cpc_medium,
                    "cpc_high_usd": cpc_high,
                    "cpc_exact_usd": cpc_exact,
                    "cpc_broad_usd": cpc_broad,
                    "cpc_avg_usd": cpc_avg,
                    "niche_category_cvr_pct": niche_cat_cvr,
                    "niche_acos_pct": niche_acos_pct,
                    "niche_return_rate_pct": niche_return_rate_pct,
                    "niche_avg_price_usd": niche_avg_price,
                    "niche_brand_count": niche_brand_cnt,
                    "niche_product_count": niche_prod_cnt,
                    "aba_search_cvr_pct": aba_search_cvr,
                    "aba_click_cvr_pct": aba_click_cvr,
                    "listing_session_cvr_pct": listing_session_cvr,
                    "ambiguous_cvr_ignored": ambiguous_cvr is not None and aba_search_cvr is None and aba_click_cvr is None and listing_session_cvr is None and niche_cat_cvr is None,
                }
                row["observed_metrics"] = [field for field, _ in _KW_TRACKED_METRICS if row.get(field) is not None]
                row["missing_metrics"] = [field for field, _ in _KW_TRACKED_METRICS if row.get(field) is None]
                rows.append(row)

    # Deduplicate identical (keyword, source_tool, window) rows when a file is ingested twice; keep the richer row
    dedup_rows_map: dict[tuple[str, str, str], dict[str, Any]] = {}
    for r in rows:
        dkey = (re.sub(r"\s+", " ", r["keyword"].lower()), r["source_tool"], r["window"])
        prev = dedup_rows_map.get(dkey)
        if prev is None or len(r["observed_metrics"]) > len(prev["observed_metrics"]):
            dedup_rows_map[dkey] = r
    rows = list(dedup_rows_map.values())

    # Per-(source_tool, window) field fill audit so unverified catalog fill rates are explicitly disclosed
    fill_groups: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    for r in rows:
        fill_groups[(r["source_tool"], r["window"])].append(r)
    source_fill_audit: list[dict[str, Any]] = []
    for (stool, win), grp in sorted(fill_groups.items()):
        populated_labels = [lbl for field, lbl in _KW_TRACKED_METRICS if any(g.get(field) is not None for g in grp)]
        unpopulated_labels = [lbl for field, lbl in _KW_TRACKED_METRICS if all(g.get(field) is None for g in grp)]
        source_fill_audit.append(
            {
                "source_tool": stool,
                "source_tool_label": _short_tool_label(stool),
                "window": win,
                "row_count": len(grp),
                "populated_metrics": populated_labels,
                "unpopulated_metrics": unpopulated_labels,
            }
        )

    # Identify primary keyword rows strictly: exact match to run_keyword OR explicitly selected niche.
    # NEVER promote an unrelated high-volume keyword as the primary keyword!
    exact_matches = [r for r in rows if re.sub(r"\s+", " ", r["keyword"].lower()) == norm_run_kw]
    explicit_matches = [r for r in rows if r.get("explicit_selected")]
    primary_match_basis = ""
    if exact_matches:
        primary_matches = exact_matches
        primary_match_basis = "exact_keyword"
    elif explicit_matches:
        primary_matches = explicit_matches
        primary_match_basis = "explicit_selected_niche"
    else:
        primary_matches = []
        primary_match_basis = "missing"
    primary_row: dict[str, Any] | None = primary_matches[0] if primary_matches else None
    primary_keyword_missing_warning = ""
    if not primary_matches and rows:
        other_kws = ", ".join(dict.fromkeys(r["keyword"] for r in rows[:5]))
        primary_keyword_missing_warning = (
            message("collected_terms_differ_from_and_no_primary_niche", other_kws, run_keyword)
        )

    def _pick_metric(field: str) -> tuple[Any, dict[str, Any] | None]:
        for mr in primary_matches:
            if mr.get(field) is not None:
                return mr[field], mr
        return None, None

    niche_cat_val, niche_cat_row = _pick_metric("niche_category_cvr_pct")
    aba_s_val, aba_s_row = _pick_metric("aba_search_cvr_pct")
    aba_c_val, aba_c_row = _pick_metric("aba_click_cvr_pct")
    lst_c_val, lst_c_row = _pick_metric("listing_session_cvr_pct")

    # Select observed CPC transparently WITHOUT ever copying exact CPC into avg CPC!
    cpc_val, cpc_row = _pick_metric("cpc_avg_usd")
    cpc_basis = message("average_cpc_cpc_avg_usd") if cpc_val is not None else ""
    if cpc_val is None:
        cpc_val, cpc_row = _pick_metric("cpc_medium_usd")
        if cpc_val is not None:
            cpc_basis = message("median_cpc_cpc_medium")
    if cpc_val is None:
        cpc_val, cpc_row = _pick_metric("cpc_exact_usd")
        if cpc_val is not None:
            cpc_basis = message("exact_match_cpc_cpc_exact_usd")

    ad_sh, ad_sh_row = _pick_metric("ad_share_pct")
    nat_cnt, nat_cnt_row = _pick_metric("organic_results")
    paid_cnt, paid_cnt_row = _pick_metric("sp_ad_slots")
    weekly_sv, weekly_sv_row = _pick_metric("estimated_weekly_search_volume")
    clk_share, clk_row = _pick_metric("top5_brand_click_share_pct")
    if clk_share is None:
        clk_share, clk_row = _pick_metric("top3_click_share_pct")

    def _src_tag(r: dict[str, Any] | None) -> str | None:
        if not r:
            return None
        return message_format("{0}@{1}({2})", r["source_tool_label"], r["window"], r["source_file"])

    # Build conversion_calibers from matching primary-keyword rows (strictly separated & source/window tagged!)
    conversion_calibers: dict[str, Any] = {
        "niche_category_cvr_pct": niche_cat_val,
        "aba_search_cvr_pct": aba_s_val,
        "aba_click_cvr_pct": aba_c_val,
        "listing_session_cvr_pct": lst_c_val,
        "niche_category_cvr_source": _src_tag(niche_cat_row),
        "aba_search_cvr_source": _src_tag(aba_s_row),
        "aba_click_cvr_source": _src_tag(aba_c_row),
        "listing_session_cvr_source": _src_tag(lst_c_row),
        "caliber_rule": message("niche_aba_search_aba_click_and_listing_session"),
    }

    # Natural vs Ad competition diagnosis (only from observed primary-keyword fields, explicitly tagged with tool & window)
    pm = stage1_metrics.get("parent_level_metrics") or {}
    cr5_rev = pm.get("brand_cr5_revenue_pct")
    top10_rev = pm.get("top10_avg_reviews")
    if primary_matches:
        nat_cnt_note = (
            message("organic_products_2", nat_cnt, nat_cnt_row['source_tool_label'], nat_cnt_row['window'])
            if (nat_cnt is not None and nat_cnt_row is not None)
            else ""
        )
        weekly_sv_note = (
            message("estimated_weekly_searches_2", weekly_sv, weekly_sv_row['source_tool_label'], weekly_sv_row['window'])
            if (weekly_sv is not None and weekly_sv_row is not None)
            else ""
        )
        if clk_share is not None and clk_row is not None:
            nat_level = message("high") if clk_share >= 50.0 else (message("moderate") if clk_share >= 30.0 else message("low_to_moderate"))
            nat_basis = message("leading_listings_took_of_clicks_sample_revenue_cr5", clk_share, clk_row['source_tool_label'], clk_row['window'], cr5_rev, top10_rev, nat_cnt_note, weekly_sv_note)
        else:
            nat_level = message("partial_data_click_share_missing") if (nat_cnt is not None or weekly_sv is not None) else message("incomplete_click_share_missing")
            nat_basis = message("sample_revenue_cr5_average_reviews_in_the_top", cr5_rev, top10_rev, nat_cnt_note, weekly_sv_note)

        paid_cnt_note = (
            message("advertised_products_2", paid_cnt, paid_cnt_row['source_tool_label'], paid_cnt_row['window'])
            if (paid_cnt is not None and paid_cnt_row is not None)
            else ""
        )
        if cpc_val is not None and cpc_row is not None:
            ad_level = message("high") if (cpc_val >= 1.5 or (ad_sh is not None and ad_sh >= 40.0)) else (message("moderate") if cpc_val >= 0.8 else message("low_to_moderate"))
            cpc_range_note = ""
            if cpc_row.get("cpc_low_usd") is not None and cpc_row.get("cpc_high_usd") is not None:
                cpc_range_note = message("range", cpc_row['cpc_low_usd'], cpc_row['cpc_high_usd'])
            ad_basis = (
                message("cpc_with_source", cpc_basis, cpc_val, cpc_range_note, cpc_row['source_tool_label'], cpc_row['window'])
                + (
                    message("ad_placement_share_2", ad_sh, ad_sh_row['source_tool_label'], ad_sh_row['window'])
                    if (ad_sh is not None and ad_sh_row is not None)
                    else message("ad_placement_share_unavailable")
                )
                + paid_cnt_note
            )
        elif paid_cnt is not None and paid_cnt_row is not None:
            ad_level = message("partial_data_observed_cpc_missing")
            ad_basis = message("observed_advertised_products_actual_cpc_is_missing_so", paid_cnt, paid_cnt_row['source_tool_label'], paid_cnt_row['window'])
        else:
            ad_level = message("observed_cpc_missing")
            ad_basis = message("no_observed_cpc_for_the_same_marketplace_and")
    else:
        nat_level = message("primary_term_or_selected_niche_missing") if (rows or unselected_niche_candidates) else message("no_jiimore_aba_or_sif_data")
        nat_basis = message("sample_revenue_cr5_top_10_listings_average_reviews", cr5_rev, top10_rev, run_keyword)
        ad_level = message("primary_term_cpc_ad_placements_missing")
        ad_basis = message("no_same_market_same_period_cpc_or_ad", run_keyword)

    window_warning = ""
    if len(windows_seen) > 1:
        window_warning = message("multiple_keyword_windows_each_row_retains_its_source", ', '.join(sorted(windows_seen)))
    elif primary_row and stage1_win and not primary_row["window_matches_stage1"]:
        window_warning = message("keyword_window_differs_from_the_listing_snapshot_allow", primary_row['window'], stage1_win)

    return {
        "status": "complete" if (cpc_val is not None and (aba_c_val is not None or lst_c_val is not None)) else ("partial" if rows else "missing"),
        "marketplace": run_marketplace,
        "stage1_snapshot_month": stage1_win,
        "windows_seen": sorted(windows_seen),
        "window_warning": window_warning,
        "primary_keyword_missing_warning": primary_keyword_missing_warning,
        "primary_match_basis": primary_match_basis,
        "primary_keyword_row": primary_row,
        "primary_cpc_usd": cpc_val,
        "primary_cpc_basis": cpc_basis,
        "primary_cpc_source": _src_tag(cpc_row),
        "keywords": rows,
        "source_fill_audit": source_fill_audit,
        "unselected_niche_candidates": unselected_niche_candidates,
        "conversion_calibers": conversion_calibers,
        "natural_competition": {"level": nat_level, "basis": nat_basis},
        "ad_competition": {"level": ad_level, "basis": ad_basis},
        "rejected_rows": rejected,
    }


def build_ad_budget_comparison(
    sku_economics: list[dict[str, Any]],
    keyword_comp: dict[str, Any],
    assumptions: dict[str, Any] | None,
) -> list[dict[str, Any]]:
    """Compare observed primary-keyword CPC against each SKU's breakeven CPC (explicitly labeled as scenario assumptions, NOT ad actuals)."""
    assump = assumptions if isinstance(assumptions, dict) else {}
    obs_cpc = keyword_comp.get("primary_cpc_usd")
    obs_cpc_basis = keyword_comp.get("primary_cpc_basis") or message("not_returned")
    test_clicks = _to_int(assump.get("cold_start_test_clicks"))
    test_daily_budget = _to_float(assump.get("daily_ad_budget_usd"))
    test_days = _to_int(assump.get("test_days"))

    comparisons: list[dict[str, Any]] = []
    for se in sku_economics:
        asin = se["asin"]
        p = se["active_price_usd"]
        be_acos = se["breakeven_acos_pct"]
        caliber_rows: list[dict[str, Any]] = []
        for cal_key, cal in (se.get("breakeven_cpc_by_caliber") or {}).items():
            cvr = cal["cvr_pct"]
            be_cpc = cal["breakeven_cpc_usd"]
            implied_cpa = round(obs_cpc / (cvr / 100.0), 2) if (obs_cpc is not None and cvr > 0) else None
            implied_acos = round(implied_cpa / p * 100.0, 2) if (implied_cpa is not None and p and p > 0) else None
            if obs_cpc is not None and be_cpc is not None:
                headroom = round(be_cpc - obs_cpc, 3)
                verdict = message("within_breakeven_under_this_assumption") if headroom >= 0 else message("above_breakeven_reduce_costs_or_improve_conversion")
            else:
                headroom = None
                verdict = message("primary_term_cpc_or_breakeven_acos_missing")
            caliber_rows.append(
                {
                    "caliber_key": cal_key,
                    "caliber_label": cal["label"],
                    "is_ad_actual": False,
                    "cvr_pct": cvr,
                    "observed_cpc_usd": obs_cpc,
                    "observed_cpc_basis": obs_cpc_basis,
                    "breakeven_cpc_usd": be_cpc,
                    "cpc_headroom_usd": headroom,
                    "implied_cpa_usd": implied_cpa,
                    "implied_acos_pct": implied_acos,
                    "verdict": verdict,
                }
            )

        if obs_cpc is not None and test_clicks is not None and test_clicks > 0:
            budget_note = message("seller_s_test_clicks", test_clicks, obs_cpc_basis, obs_cpc, obs_cpc * test_clicks)
        elif test_daily_budget is not None and test_days is not None:
            est_clicks = int(test_daily_budget * test_days / obs_cpc) if (obs_cpc and obs_cpc > 0) else None
            budget_note = (
                message("seller_s_budget_day_days", test_daily_budget, test_days, test_daily_budget * test_days)
                + (message("about_clicks_at_usd", obs_cpc_basis, obs_cpc, est_clicks) if est_clicks is not None else message("observed_cpc_missing_so_clicks_cannot_be_estimated"))
            )
        else:
            cpc_txt = message("usd_amount", obs_cpc) if obs_cpc is not None else message("observed_primary_term_cpc")
            budget_note = (
                message("test_budget_missing_cold_start_test_clicks_or", cpc_txt)
            )

        comparisons.append(
            {
                "asin": asin,
                "brand": se["brand"],
                "role": se["role"],
                "active_price_usd": p,
                "breakeven_acos_pct": be_acos,
                "observed_cpc_usd": obs_cpc,
                "observed_cpc_basis": obs_cpc_basis,
                "caliber_comparisons": caliber_rows,
                "budget_note": budget_note,
            }
        )
    return comparisons


# =============================================================================
# Module 4: Per-SKU Compliance & Patent Matrix (Never Fabricating Passes!)
# =============================================================================


def _detect_sku_morphology(sku: dict[str, Any]) -> dict[str, bool]:
    """Infer physical morphology strictly from observed Stage-1 title/SKU/track."""
    blob = f"{sku.get('title', '')} {sku.get('sku', '')} {sku.get('track_name', '')}".lower()
    tid = _clean_str(sku.get("track_id")).lower()
    has_lithium_pump = (
        tid in {"cordless_rechargeable_pump_kit", "digital_high_pressure_pump", "premium_integrated_system"}
        or bool(re.search(r"rechargeable|cordless|wireless\s+pump|battery|built[\s-]*in\s+pump|usb-c\s+pump", blob))
    )
    has_wired_electric_pump = (
        tid == "usb_wired_electric_pump_kit"
        or bool(re.search(r"plug[\s-]*in\s+electric\s+pump|wired\s+pump|electric\s+pump|epump", blob))
    )
    is_plastic_bag = bool(
        re.search(r"vacuum|bag|bags|space\s+saver|compression|pouch|storage|packing\s+cube|pa\+pe|pe\b|tpu", blob)
    )
    mentions_food = bool(re.search(r"food\s+sealer|sous\s+vide|freezer\s+food|kitchen\s+food", blob))
    return {
        "has_lithium_pump": has_lithium_pump,
        "has_wired_electric_pump": has_wired_electric_pump and not has_lithium_pump,
        "has_any_electric_pump": has_lithium_pump or has_wired_electric_pump,
        "is_plastic_bag": is_plastic_bag,
        "mentions_food": mentions_food,
    }


def _load_compliance_evidence_map(
    compliance_files: list[dict[str, Any]],
    run_marketplace: str,
) -> tuple[dict[tuple[str, str], dict[str, Any]], list[dict[str, Any]]]:
    """Load factual supplier certificate / patent screening records, rejecting cross-marketplace items."""
    ev_map: dict[tuple[str, str], dict[str, Any]] = {}
    rejected: list[dict[str, Any]] = []
    for fentry in compliance_files:
        rel = fentry["relative_path"]
        for call in _extract_calls_or_root(fentry["payload"]):
            data = call.get("data")
            items = data.get("checks") if isinstance(data, dict) and isinstance(data.get("checks"), list) else (data if isinstance(data, list) else [])
            for item in items:
                if not isinstance(item, dict):
                    continue
                asin = _clean_str(item.get("target_asin") or item.get("asin")).upper()
                rid = _clean_str(item.get("requirement_id")).lower()
                mp = _clean_str(item.get("marketplace") or run_marketplace).upper()
                if mp != run_marketplace:
                    rejected.append({"file": rel, "asin": asin, "requirement_id": rid, "reason": message("marketplace_differs_from", mp, run_marketplace)})
                    continue
                if asin and rid:
                    ev_map[(asin, rid)] = {
                        "status": _clean_str(item.get("status") or message("evidence_received_pending_review")),
                        "evidence_source": _clean_str(item.get("evidence_source") or rel),
                        "report_id": _clean_str(item.get("report_id") or ""),
                        "notes": _clean_str(item.get("notes") or ""),
                        "formal_legal_clearance": bool(item.get("formal_legal_clearance")),
                    }
    return ev_map, rejected


def build_compliance_matrix(
    target_skus: list[dict[str, Any]],
    compliance_files: list[dict[str, Any]],
    run_marketplace: str,
) -> dict[str, Any]:
    """Generate per-SKU compliance & patent verification checklist by morphology and marketplace."""
    ev_map, rejected = _load_compliance_evidence_map(compliance_files, run_marketplace)
    mp = run_marketplace.upper()
    is_us = mp == "US"
    is_eu = mp in {"DE", "FR", "IT", "ES"}
    is_uk = mp == "UK"

    per_sku: list[dict[str, Any]] = []
    for sku in target_skus:
        asin = sku["asin"]
        morph = _detect_sku_morphology(sku)
        items: list[dict[str, Any]] = []

        def _add(req_id: str, name: str, applicability: str, docs: str, default_status: str, is_patent: bool = False) -> None:
            ev = ev_map.get((asin, req_id))
            if ev:
                # Never allow self-claimed patent clearance without formal legal FTO opinion
                if is_patent and not ev.get("formal_legal_clearance"):
                    status = message("preliminary_screening_documented_obtain_a_professional_freedom_to")
                else:
                    status = ev["status"] or default_status
                src = ev["evidence_source"] + (message("reference", ev['report_id']) if ev["report_id"] else "")
                if ev["notes"]:
                    src = f"{src}；{ev['notes']}"
            else:
                status = default_status
                src = message("no_evidence_on_file_verify_before_sampling_or")
            items.append(
                {
                    "requirement_id": req_id,
                    "requirement": name,
                    "applicability": applicability,
                    "required_documents": docs,
                    "evidence_source": src,
                    "verification_status": status,
                }
            )

        if is_us:
            if morph["is_plastic_bag"]:
                _add(
                    "us_suffocation_warning",
                    message("plastic_film_suffocation_warnings_cpsc_us_states_and"),
                    message("applies_to_thin_film_compression_bags_and_clear"),
                    message("check_opening_size_and_film_thickness_against_warning"),
                    message("pending_packaging_artwork"),
                )
                _add(
                    "us_ca_prop65",
                    message("california_proposition_65_phthalates_lead_and_dehp"),
                    message("applies_to_pa_pe_or_tpu_bags_and"),
                    message("obtain_a_third_party_prop_65_test_report"),
                    message("awaiting_supplier_documentation"),
                )
            if morph["has_lithium_pump"]:
                _add(
                    "us_un383_hazmat",
                    message("lithium_battery_transport_and_dangerous_goods_review_un38"),
                    message("applies_to_cordless_pumps_with_a_built_in"),
                    message("obtain_current_un38_3_report_and_summary_1"),
                    message("awaiting_supplier_documents_shipment_blocker"),
                )
                _add(
                    "us_ul_battery",
                    message("battery_and_charging_safety_ul_2056_ul_62133"),
                    message("depends_on_battery_construction_and_marketplace_requirements"),
                    message("verify_cell_ul_certification_and_bms_overcharge_and"),
                    message("applicability_pending"),
                )
            if morph["has_any_electric_pump"]:
                _add(
                    "us_fcc_part15",
                    message("fcc_part_15_electromagnetic_compatibility_sdoc"),
                    message("applies_to_powered_or_wireless_pumps"),
                    message("request_the_model_specific_fcc_part_15_sdoc"),
                    message("awaiting_supplier_documentation"),
                )
            elif morph["is_plastic_bag"]:
                _add(
                    "us_fcc_part15",
                    message("fcc_part_15_lithium_battery_un38_3"),
                    message("inapplicable_only_after_confirming_there_is_no_electric"),
                    message("inspect_a_sample_for_electronic_or_battery_components"),
                    message("awaiting_sample_inspection"),
                )
            _add(
                "us_fda",
                message("fda_food_contact_requirements"),
                message("applies_if_food_use_is_claimed") if morph["mentions_food"] else message("inapplicable_to_clothing_storage_avoid_food_preservation_claims"),
                message("review_the_listing_and_packaging_for_food_contact"),
                message("listing_copy_pending_review"),
            )
            _add(
                "us_ip_patent",
                message("us_trademarks_design_and_utility_patents_uspto_pump"),
                message("required_established_brands_may_actively_enforce_rights"),
                message("screen_pump_shape_valve_structure_packaging_and_brand"),
                message("unverified_infringement_risk_remains_open"),
                is_patent=True,
            )
        elif is_eu or is_uk:
            reg_prefix = "EU CE / RoHS / GPSR" if is_eu else "UKCA / RoHS"
            _add(
                "eu_uk_gpsr_safety",
                message("general_product_safety_and_eu_uk_representative_details", reg_prefix),
                message("required_for_marketplace", mp),
                message("request_the_declaration_of_conformity_technical_file_and"),
                message("awaiting_supplier_documentation"),
            )
            if morph["has_lithium_pump"]:
                _add(
                    "eu_uk_battery_un383",
                    message("un38_3_eu_uk_battery_regulations_and_weee"),
                    message("applies_to_cordless_pumps_with_lithium_batteries"),
                    message("request_un38_3_sds_battery_markings_and_the"),
                    message("awaiting_supplier_documents_shipment_blocker"),
                )
            _add(
                "eu_uk_ip_patent",
                message("trademark_and_design_search_euipo_ukipo", mp),
                message("required"),
                message("have_a_specialist_screen_the_design_and_brand"),
                message("unverified_infringement_risk_remains_open"),
                is_patent=True,
            )
        else:
            _add(
                "local_safety_and_ip",
                message("electronics_battery_packaging_and_local_ip_requirements", mp),
                message("check_each_requirement_against_current_rules_in", mp),
                message("request_local_safety_and_battery_transport_reports_where"),
                message("unverified_2"),
                is_patent=True,
            )

        morph_desc_parts = []
        if morph["has_lithium_pump"]:
            morph_desc_parts.append(message("cordless_lithium_battery_pump"))
        elif morph["has_wired_electric_pump"]:
            morph_desc_parts.append(message("wired_or_usb_powered_pump"))
        else:
            morph_desc_parts.append(message("no_electric_pump_identified_pump_type_to_verify"))
        if morph["is_plastic_bag"]:
            morph_desc_parts.append(message("plastic_or_multilayer_compression_bag"))

        per_sku.append(
            {
                "asin": asin,
                "brand": sku["brand"],
                "role": sku["role"],
                "marketplace": mp,
                "morphology_summary": join_messages(" + ", morph_desc_parts),
                "requirements": items,
            }
        )

    return {
        "marketplace": mp,
        "per_sku": per_sku,
        "rejected_records": rejected,
        "disclaimer": message("verification_reflects_the_evidence_on_file_missing_certificates"),
    }


# =============================================================================
# Top-level Orchestrator & Markdown Renderer for Chapters 7-10
# =============================================================================


def build_cold_start_playbook(
    top100_47col: list[dict[str, Any]],
    target_skus: list[dict[str, Any]],
    keyword_comp: dict[str, Any],
    primary_keyword: str,
    *,
    anomaly_asins: set[str] | None = None,
) -> dict[str, Any]:
    """Derive head vs long-tail keyword split and weak-competitor ASIN Product Targeting targets from observed data."""
    p_kw_low = primary_keyword.strip().lower()
    head_by_kw: dict[str, dict[str, Any]] = {}
    long_by_kw: dict[str, dict[str, Any]] = {}
    for kr in keyword_comp.get("keywords") or []:
        kw_txt = _clean_str(kr.get("keyword"))
        kw_low = re.sub(r"\s+", " ", kw_txt.lower())
        if not kw_low:
            continue
        words = [w for w in re.split(r"\s+", kw_low) if w]
        is_head = (kw_low == p_kw_low) or (len(words) <= 3 and p_kw_low and kw_low in p_kw_low)
        entry = {
            "keyword": kw_txt,
            "cpc_usd": kr.get("cpc_exact_usd") or kr.get("cpc_avg_usd") or kr.get("cpc_medium_usd"),
            "search_volume": kr.get("search_volume") or kr.get("estimated_weekly_search_volume"),
        }
        bucket = head_by_kw if is_head else long_by_kw
        prev = bucket.get(kw_low)
        if prev is None or (prev.get("cpc_usd") is None and entry.get("cpc_usd") is not None) or (prev.get("search_volume") is None and entry.get("search_volume") is not None):
            bucket[kw_low] = entry
    head_terms = list(head_by_kw.values())
    long_tail_terms = list(long_by_kw.values())

    # Identify exploitable same-price-band Product Targeting ASINs:
    # Exclude mega-bestsellers (>=2000 reviews), flagged anomaly listings (e.g. BSR/sales divergence),
    # and significantly cheaper listings (<85% ref_price) so new launches don't burn ad spend!
    excluded_anomalies = {a.upper() for a in (anomaly_asins or set())}
    primary_prices = [s["snapshot_price_usd"] for s in target_skus if not s.get("is_optional_contrast") and s.get("snapshot_price_usd")]
    ref_price = sum(primary_prices) / len(primary_prices) if primary_prices else None
    pt_candidates: list[dict[str, Any]] = []
    for row in top100_47col:
        asin = _clean_str(row.get("ASIN")).upper()
        if not asin or asin in excluded_anomalies:
            continue
        price = _to_float(row.get("当前售价"))
        rating = _to_float(row.get("星级"))
        revs = _to_int(row.get("评论数"))
        units = _to_int(row.get("月销量(精灵估算)")) or 0
        rev_usd = _to_float(row.get("近30天月销售额")) or 0.0
        if ref_price is not None and price is not None:
            if not (ref_price * 0.85 <= price <= ref_price * 1.50):
                continue
        if revs is not None and revs >= 2000:
            continue
        weak_reasons: list[str] = []
        if revs is not None and revs < 300:
            weak_reasons.append(message("few_reviews", revs))
        if rating is not None and rating <= 4.1:
            weak_reasons.append(message("low_rating", rating))
        elif rating is not None and rating <= 4.3 and (revs is None or revs < 800):
            weak_reasons.append(message("low_rating_and_moderate_review_count", rating))
        if not weak_reasons:
            continue
        pt_candidates.append(
            {
                "asin": asin,
                "brand": _clean_str(row.get("品牌") or message("brand_unspecified")),
                "price_usd": price,
                "rating": rating,
                "ratings_count": revs,
                "monthly_units": units,
                "monthly_revenue_usd": rev_usd,
                "weakness": join_messages(message("list_separator"), weak_reasons),
            }
        )
    pt_candidates.sort(key=lambda x: (-(x["monthly_revenue_usd"] or 0.0), -(x["monthly_units"] or 0)))

    return {
        "head_terms": head_terms[:5],
        "long_tail_terms": long_tail_terms[:8],
        "product_targeting_asins": pt_candidates[:4],
        "ref_price_usd": round(ref_price, 2) if ref_price is not None else None,
    }


def build_merchant_decisions(
    metrics: dict[str, Any],
    top100_47col: list[dict[str, Any]],
    stage2_inputs: dict[str, Any],
    *,
    explicit_target_asins: list[str] | None = None,
    explicit_contrast_asin: str = "",
) -> dict[str, Any]:
    """Build all 4 Stage-2 merchant decision sections deterministically."""
    mp = _clean_str(metrics.get("marketplace") or "US").upper()
    kw = _clean_str(metrics.get("primary_keyword"))
    snap_months = metrics.get("snapshot_months") or []
    assumptions = stage2_inputs.get("merchant_assumptions")

    target_skus = resolve_target_skus(
        metrics,
        top100_47col,
        assumptions=assumptions,
        explicit_target_asins=explicit_target_asins,
        explicit_contrast_asin=explicit_contrast_asin,
    )
    keyword_comp = analyze_keyword_competition(
        stage2_inputs.get("keyword_competition_files") or [],
        run_marketplace=mp,
        run_keyword=kw,
        stage1_snapshot_months=snap_months,
        stage1_metrics=metrics,
    )
    economics = compute_sku_economics(
        target_skus,
        stage2_inputs.get("supplier_quotes_files") or [],
        assumptions=assumptions,
        keyword_summary=keyword_comp,
        run_marketplace=mp,
        run_keyword=kw,
    )
    reviews = analyze_negative_reviews(
        target_skus,
        stage2_inputs.get("negative_reviews_files") or [],
        run_marketplace=mp,
    )
    ad_budget = build_ad_budget_comparison(
        economics["sku_economics"],
        keyword_comp,
        assumptions=assumptions,
    )
    anomaly_asins = {
        _clean_str(a.get("asin")).upper()
        for a in (metrics.get("anomalies") or [])
        if _clean_str(a.get("asin"))
    }
    cold_start_playbook = build_cold_start_playbook(
        top100_47col,
        target_skus,
        keyword_comp,
        kw,
        anomaly_asins=anomaly_asins,
    )
    compliance = build_compliance_matrix(
        target_skus,
        stage2_inputs.get("compliance_checks_files") or [],
        run_marketplace=mp,
    )
    import social_feedback as sf_mod

    social = sf_mod.analyze_social_feedback(
        stage2_inputs.get("social_feedback_files") or [],
        run_keyword=kw,
        category_label=_clean_str(metrics.get("category_label")),
        category_profile=_clean_str(metrics.get("category_profile") or "generic"),
        target_skus=target_skus,
    )

    return {
        "schema_version": "merchant-decisions-v1",
        "marketplace": mp,
        "primary_keyword": kw,
        "target_skus": target_skus,
        "economics": economics,
        "negative_reviews": reviews,
        "keyword_competition": keyword_comp,
        "ad_budget_comparison": ad_budget,
        "cold_start_playbook": cold_start_playbook,
        "compliance": compliance,
        "social_feedback": social,
        "stage2_ledger": stage2_inputs.get("stage2_ledger") or [],
    }


def _fmt_usd(v: float | None, decimals: int = 2) -> str:
    if v is None:
        return tr("pending")
    sign = "-" if v < 0 else ""
    return report_format("{0}{usd}{1:,.{decimals}f}", sign, abs(v), decimals=decimals)


def _fmt_listing_price(value: float | None, decimals: int = 2) -> str:
    if value is None:
        return tr("pending")
    return report_format("{money}{0:,.{decimals}f}", value, decimals=decimals)


def _fmt_pct(v: float | None, decimals: int = 1) -> str:
    if v is None:
        return tr("pending")
    return report_format("{0:.{decimals}f}%", v, decimals=decimals)


def render_merchant_decisions_md(decisions: dict[str, Any]) -> str:
    """Render Chapters 7-10 in GitHub Flavored Markdown with compact tables for the Setall Doc reader."""
    lines: list[str] = []
    econ = decisions["economics"]
    revs = decisions["negative_reviews"]
    kwc = decisions["keyword_competition"]
    ad_cmp = decisions["ad_budget_comparison"]
    comp = decisions["compliance"]

    # -------------------------------------------------------------------------
    # Chapter 7: Per-SKU Sourcing, 3-Scenario Net Profit & Breakeven Ceilings
    # -------------------------------------------------------------------------
    lines.extend(
        [
            tr("7_unit_economics_and_sourcing_limits"),
            "",
            tr("calculations_use_observed_fba_fees_and_package_weights"),
            "",
        ]
    )

    if econ.get("candidate_or_dropship_quotes"):
        lines.append(tr("indicative_or_dropship_quotes_excluded_from_bulk_order", len(econ['candidate_or_dropship_quotes'])))
        for cq in econ["candidate_or_dropship_quotes"]:
            p_txt = tr("quote_amount", cq['currency'], cq['set_price_orig']) if cq.get("set_price_orig") is not None else tr("price_missing")
            lines.append(
                tr("target_moq", cq['offer_id'], cq['supplier'], cq['target_asin'], p_txt, cq['moq'] or tr("unspecified"), cq['reason'])
            )
        lines.append("")

    if econ["rejected_quotes"]:
        lines.append(tr("quotes_excluded_for_incomplete_or_mismatched_evidence", len(econ['rejected_quotes'])))
        for rq in econ["rejected_quotes"]:
            lines.append(tr("quote_target", rq['offer_id'], rq['supplier'], rq['target_asin'], rq['reason']))
        lines.append("")

    for se in econ["sku_economics"]:
        tag = tr("optional_premium_comparison") if se["is_optional_contrast"] else se["role"]
        lines.append(tr("rating_band_7", econ['sku_economics'].index(se) + 1, se['asin'], se['brand'], tag))
        lines.append("")
        q = se["selected_quote"]
        quote_txt = (
            tr(
                "supplier_moq_per_set_unit",
                q['supplier'],
                q['offer_id'],
                q['moq'] or tr("unspecified"),
                q['currency'],
                q['set_price_orig'],
                q['price_unit'],
            )
            + (f"×{q['units_per_set']}" if q["price_unit"] == "per_piece" else "")
            + (tr("exchange_rate", se['fx_rate_cny_per_usd']) if q["currency"] == "CNY" and se["fx_rate_cny_per_usd"] else "")
            + tr("quote_source", q['source_file'])
            if q
            else tr("no_eligible_supplier_quote")
        )
        if se.get("quote_comparison_gaps"):
            if q:
                quote_txt += tr("other_quotes_excluded_from_the_usd_per_set") + tr("clause_separator").join(map(display, se["quote_comparison_gaps"]))
            else:
                quote_txt = tr("specification_matched_missing_inputs_prevent_a_usd_price")
        price_format = _fmt_usd if se["active_price_basis"] == message("seller_s_target_price") else _fmt_listing_price
        fee_format = _fmt_usd if se["fba_source"] == "merchant_assumptions" else _fmt_listing_price
        kg_txt = tr("kg", se['package_weight_kg']) if se["package_weight_kg"] else tr("measurement_pending")
        lines.extend(
            [
                tr("pricing_and_logistics_snapshot_historical_average_fba_fee", se['active_price_basis'], price_format(se['active_price_usd']), _fmt_listing_price(se['snapshot_price_usd']), _fmt_listing_price(se['average_price_usd']), fee_format(se['fba_fee_usd']), se['fba_source'], se['package_weight_raw'] or tr("missing_2"), kg_txt, se['freight_basis']),
                tr("supplier_quote", quote_txt),
                tr("base_case_tax_inclusive_sourcing_ceiling", _fmt_usd(se['max_acceptable_cogs_usd']))
                + (tr("cny", se['max_acceptable_cogs_cny']) if se["max_acceptable_cogs_cny"] is not None else "")
                + tr("breakeven_acos", _fmt_pct(se['breakeven_acos_pct'], 2)),
                "",
                tr("scenario_sourcing_freight_referral_fee_fba_returns_storage"),
                "|---|---:|---:|---:|---:|---:|",
            ]
        )
        for sc_key, sc_label in (("conservative", tr("conservative")), ("neutral", tr("base_case")), ("optimistic", tr("optimistic"))):
            s = se["scenarios"][sc_key]
            rs_sum = (
                round(s["returns_usd"] + s["storage_usd"], 2)
                if (s["returns_usd"] is not None and s["storage_usd"] is not None)
                else None
            )
            ad_tag = tr("cost_and_percent", _fmt_usd(s['ad_cost_usd']), s['ad_acos_pct']) if (s["ad_cost_usd"] is not None and s["ad_acos_pct"] is not None) else tr("pending")
            lines.append(
                report_format(
                    "| {0} | {1} / {2} | {3} / {4} | {5} / {6} | **{7}** / {8} | {9} |",
                    sc_label,
                    _fmt_usd(s['cogs_usd']),
                    _fmt_usd(s['freight_usd']),
                    _fmt_usd(s['referral_fee_usd']),
                    _fmt_usd(s['fba_fee_usd']),
                    _fmt_usd(rs_sum),
                    ad_tag,
                    _fmt_usd(s['net_profit_usd']),
                    _fmt_pct(s['net_margin_pct']),
                    _fmt_pct(s['roi_pct']),
                )
            )
        lines.append("")

        if se["breakeven_cpc_by_caliber"]:
            cpc_parts = [
                tr("breakeven_cpc", v['label'], v['cvr_pct'], _fmt_usd(v['breakeven_cpc_usd'], 3))
                for v in se["breakeven_cpc_by_caliber"].values()
            ]
            lines.append(tr("breakeven_cpc_by_conversion_basis", tr("inline_separator").join(cpc_parts)))
        else:
            lines.append(tr("breakeven_cpc_2", se['formulas']['breakeven_cpc_formula']))

        if se.get("promo_price_alert"):
            lines.append(tr("possible_discount_or_coupon", se['promo_price_alert']))

        fba_tip = (se.get("fba_packaging_tip") or {}).get("tip_zh") or ""
        ret_5pp = se.get("return_sensitivity_per_5pp_usd")
        ret_txt = (
            tr("a_5_percentage_point_rise_in_returns_costs", ret_5pp)
            if ret_5pp is not None
            else tr("a_5_percentage_point_rise_in_returns_costs_2")
        )
        lines.append(tr("packaging_and_returns", fba_tip, ret_txt))

        lc = se.get("launch_capital") or {}
        lc_parts: list[str] = []
        if lc.get("inventory_and_freight_usd") is not None:
            cny_s = tr("cny_2", lc['inventory_and_freight_cny']) if lc.get("inventory_and_freight_cny") is not None else ""
            lc_parts.append(
                tr("opening_inventory_and_freight_sets", lc['initial_units_basis'], lc['initial_units'], lc['inventory_and_freight_usd'], cny_s)
            )
        if lc.get("ad_test_budget_usd") is not None:
            lc_parts.append(tr("launch_ad_tests", lc['ad_test_budget_usd']))
        if lc.get("visual_and_vine_budget_usd") is not None:
            lc_parts.append(tr("creative_and_vine_costs", lc['visual_and_vine_budget_usd']))
        if lc_parts:
            miss_s = tr("still_missing", tr("list_separator").join(map(display, lc['missing_components']))) if lc.get("missing_components") else ""
            lines.append(
                tr("launch_capital_confirmed_subtotal", lc['known_subtotal_usd'], ' + '.join(lc_parts), miss_s)
            )
        else:
            lines.append(
                tr(
                    "launch_capital_missing_formula_complete_the_inputs_to",
                    tr("list_separator").join(map(display, lc.get('missing_components') or [tr("moq_sourcing_freight_or_ad_budget")])),
                    lc.get('formula', tr("launch_capital_opening_inventory_and_freight_ad_tests")),
                )
            )

        if se["missing_inputs"]:
            lines.append(tr("profit_formulas", se['formulas']['net_profit_formula'], se['formulas']['max_cogs_formula'], se['formulas']['breakeven_acos_formula']))
            if se["active_price_usd"] is not None and se["fba_fee_usd"] is not None:
                ref_p = se["active_price_usd"]
                ref_fba = se["fba_fee_usd"]
                ref_comm_pct = se["referral_fee_pct"] if se["referral_fee_pct"] is not None else 15.0
                ref_comm_lbl = tr("stated_referral_fee", ref_comm_pct) if se["referral_fee_pct"] is not None else tr("standard_referral_fee_reference_of_15")
                ref_fx = se["fx_rate_cny_per_usd"]
                fx_label = tr("fx_rate", ref_fx) if ref_fx is not None else tr("exchange_rate_pending")
                lines.extend(
                    [
                        tr("factory_negotiation_reference_not_a_supplier_quote_at", ref_p, ref_fba, ref_comm_lbl),
                        "",
                        tr("target_margin_balance_after_fees_ads_returns_and", fx_label),
                        "|---:|---:|---:|---:|",
                    ]
                )
                for tgt_m_ref in (10.0, 15.0, 20.0):
                    # Remaining landed cost ceiling = P * (1 - comm% - 20% ad/ret/stor - tgt_m%) - FBA
                    landed_cap = round(ref_p * (1.0 - (ref_comm_pct + 20.0 + tgt_m_ref) / 100.0) - ref_fba, 2)
                    cny_cap = landed_cap * ref_fx if landed_cap > 0 and ref_fx is not None else None
                    cap_txt = tr("landed_ceiling", landed_cap) if landed_cap > 0 else tr("unprofitable", landed_cap)
                    cny_txt = tr("cny_3", cny_cap) if cny_cap is not None else (tr("exchange_rate_pending") if landed_cap > 0 else tr("no_room_for_sourcing_cost"))
                    rem_before_tgt = round(ref_p * (1.0 - (ref_comm_pct + 20.0) / 100.0) - ref_fba, 2)
                    lines.append(tr("landed_cost_row", tgt_m_ref, rem_before_tgt, cap_txt, cny_txt))
                lines.append("")
            lines.append(tr("complete_the_quotes_and_cost_assumptions_below_to"))
            lines.append(tr("inputs_to_request"))
            for m in se["missing_inputs"]:
                lines.append(f"  - `{m}`")
            lines.append(
                tr("profit_decision_request_a_tax_inclusive_tiered_quote", se['asin'])
            )
        else:
            neu_sc = se["scenarios"]["neutral"]
            tgt_m = se.get("target_net_margin_pct")
            tgt_txt = tr("percentage_one_decimal", tgt_m) if tgt_m is not None else tr("target_net_margin")
            max_cny_txt = tr("cny", se['max_acceptable_cogs_cny']) if se["max_acceptable_cogs_cny"] is not None else ""
            if neu_sc["net_margin_pct"] is not None and (tgt_m is None or neu_sc["net_margin_pct"] >= tgt_m):
                prof_next = tr("confirm_price_tiers_moq_lead_time_and_sample", se['asin'])
            else:
                prof_next = tr("base_case_margin_is_below_negotiate_sourcing_freight", _fmt_pct(neu_sc['net_margin_pct']), tgt_txt)
            lines.append(
                tr("profit_decision_base_case_unit_profit_net_margin", _fmt_usd(neu_sc['net_profit_usd']), _fmt_pct(neu_sc['net_margin_pct']), _fmt_pct(neu_sc['roi_pct']), _fmt_usd(se['max_acceptable_cogs_usd']), max_cny_txt, _fmt_pct(se['breakeven_acos_pct'], 2), prof_next, _fmt_usd(se['max_acceptable_cogs_usd']), tgt_txt)
            )
        lines.append("")

    # -------------------------------------------------------------------------
    # Chapter 8: 1-3★ Real Buyer Reviews & Sample Kill Criteria
    # -------------------------------------------------------------------------
    lines.extend(
        [
            tr("8_negative_reviews_and_sample_acceptance_criteria"),
            "",
            tr("counts_use_deduplicated_1_3_star_reviews_collected"),
            "",
        ]
    )
    if revs["rejected_reviews"]:
        lines.append(tr("excluded_reviews_from_other_marketplaces_or_asins", len(revs['rejected_reviews'])))
        lines.append("")

    for idx, ra in enumerate(revs["per_asin"], 1):
        sb = ra["star_breakdown"]
        raw_ret = ra.get("raw_returned_total", ra["raw_1_3_star_count"])
        raw_ret_note = tr("returned_with_1_3_stars", raw_ret, ra['raw_1_3_star_count']) if raw_ret != ra["raw_1_3_star_count"] else tr("original_records", ra['raw_1_3_star_count'])
        lines.extend(
            [
                tr("rating_band_8", idx, ra['asin'], ra['brand'], ra['role']),
                "",
                tr("review_sample_n_unique_reviews_1_2_3", ra['deduped_1_3_star_count'], sb['1'], sb['2'], sb['3'], raw_ret_note, ra['duplicates_removed'], ra['date_span'], ra['note']),
                "",
            ]
        )
        if ra["themes"]:
            lines.extend(
                [
                    tr("complaint_count_share_review_excerpts_inspection_steps_reject"),
                    "|---|---:|---|---|---|",
                ]
            )
            for t in ra["themes"]:
                ev_txt = tr("clause_separator").join(map(display, t["evidence_quotes"])).replace("|", "/")
                lines.append(
                    tr("review_theme_row", t['theme_name'], t['count'], t['share_pct'], ev_txt, t['inspection_step'], t['kill_criterion'])
                )
            lines.append("")
            classified_themes = [t for t in ra["themes"] if t.get("theme_id") != "other_uncategorized"]
            if classified_themes:
                top_themes_str = tr("list_separator").join(tr("reviews", t['theme_name'], t['count'], t['share_pct']) for t in classified_themes[:2])
                lines.append(
                    tr("for_unique_negative_reviews_point_to_test_competitor", ra['asin'], ra['deduped_1_3_star_count'], top_themes_str)
                )
            else:
                lines.append(
                    tr("only_negative_reviews_are_available_for_with_no", ra['asin'], ra['deduped_1_3_star_count'])
                )
            lines.append("")
        else:
            lines.append(
                tr("collect_1_3_star_reviews_for_from_the", ra['asin'])
            )
            lines.append("")

    import social_feedback as sf_mod

    social_data = decisions.get("social_feedback")
    qc_social_md = sf_mod.render_social_qc_subsection(social_data)
    if qc_social_md:
        lines.append(qc_social_md)
        lines.append("")

    # 8.5 Visual / Video Shot List & High-Return Badge Warning (derived strictly from observed reviews + verified social evidence)
    shot_rows: list[tuple[str, str, str]] = []
    seen_shot_topics: set[str] = set()
    for ra in revs["per_asin"]:
        for t in ra.get("themes") or []:
            vd = _clean_str(t.get("visual_deliverable"))
            if not vd or t["theme_name"] in seen_shot_topics:
                continue
            seen_shot_topics.add(t["theme_name"])
            shot_rows.append(
                (
                    t["theme_name"],
                    tr("amazon_1_3_star_reviews_matches", ra['asin'], t['count'], t['share_pct']),
                    vd,
                )
            )
    if social_data:
        v_cards = social_data.get("verified_evidence_cards") or []
        if v_cards:
            for c in v_cards[:3]:
                if c["topic"] in seen_shot_topics:
                    continue
                seen_shot_topics.add(c["topic"])
                ids_s = tr("list_separator").join(f"`{i}`" for i in (c.get("evidence_ids") or [])[:2])
                shot_rows.append(
                    (
                        c["topic"],
                        tr("verified_social_evidence_card_purchase_unconfirmed", ids_s),
                        c["action_zh"],
                    )
                )
        else:
            for rc in (social_data.get("listing_marketing_recs") or [])[:2]:
                if rc["theme_name"] in seen_shot_topics:
                    continue
                seen_shot_topics.add(rc["theme_name"])
                ids_s = tr("list_separator").join(f"`{r['id']}`" for r in (rc.get("evidence_refs") or [])[:2])
                shot_rows.append(
                    (
                        rc["theme_name"],
                        tr("social_discussion_purchase_unconfirmed", ids_s),
                        rc["recommendation"],
                    )
                )

    lines.extend(
        [
            tr("8_5_listing_photo_and_video_brief_and"),
            "",
            tr("frequently_returned_item_check_benchmark_listings_for_this"),
            "",
        ]
    )
    if shot_rows:
        lines.extend(
            [
                tr("concern_evidence_photos_short_video_or_a_content"),
                "|---|---|---|",
            ]
        )
        for topic, src, deliverable in shot_rows[:6]:
            lines.append(report_format("| {0} | {1} | {2} |", topic, src, display(deliverable).replace('|', '/')))
        lines.append("")
    else:
        lines.extend(
            [
                tr("no_verified_review_themes_or_social_evidence_yet"),
                "",
            ]
        )

    # -------------------------------------------------------------------------
    # Chapter 9: Keyword ABA/SIF/CPC, Conversion Calibers & Ad Budget
    # -------------------------------------------------------------------------
    def _compact_win(w: str) -> str:
        s = _clean_str(w)
        if len(s) <= 32:
            return s
        dates = sorted(set(re.findall(r"\d{4}-\d{2}-\d{2}", s)))
        if len(dates) >= 2:
            return tr("rolling_window", dates[0], dates[-1])
        if len(dates) == 1:
            return tr("rolling_window_2", dates[0])
        return s[:28] + "…"

    compact_windows = list(dict.fromkeys(_compact_win(w) for w in kwc["windows_seen"]))
    lines.extend(
        [
            tr("9_search_competition_cpc_and_breakeven_conversion"),
            "",
            tr("coverage_marketplace_listing_snapshot_keyword_periods", kwc['marketplace'], kwc['stage1_snapshot_month'] or tr("unspecified"), ', '.join(compact_windows) or tr("not_collected")),
            tr("organic_competition", kwc['natural_competition']['level'], kwc['natural_competition']['basis']),
            tr("ad_competition", kwc['ad_competition']['level'], kwc['ad_competition']['basis']),
            tr("conversion_measures", kwc['conversion_calibers']['caliber_rule']),
            "",
        ]
    )
    if kwc["window_warning"]:
        lines.append(tr("different_time_periods_compare_each_source_within_its", tr("clause_separator").join(compact_windows)))
        lines.append("")
    if kwc.get("primary_keyword_missing_warning"):
        lines.append(tr("primary_search_term_unavailable", kwc['primary_keyword_missing_warning']))
        lines.append("")
    if kwc.get("unselected_niche_candidates"):
        lines.append(
            tr("choose_a_jiimore_niche_candidates_in_the_ingest", len(kwc['unselected_niche_candidates']))
            + tr("list_separator").join(f"`{c['niche_name']}`" for c in kwc["unselected_niche_candidates"][:4])
            + tr("see_merchant_decisions_json_for_all_candidate_ids")
        )
        lines.append("")
    if kwc["rejected_rows"]:
        lines.append(tr("excluded_keyword_records_from_other_markets_missing_periods", len(kwc['rejected_rows'])))
        for rj in kwc["rejected_rows"]:
            lines.append(tr("excluded_keyword_record", rj['keyword'], rj['file'], rj['reason']))
        lines.append("")

    if kwc["keywords"]:
        lines.extend(
            [
                tr("keyword_period_source_searches_weekly_estimate_aba_organic"),
                "|---|---:|---|---:|---:|---:|---:|",
            ]
        )
        for kr in kwc["keywords"]:
            sv_parts = []
            if kr["search_volume"] is not None:
                sv_parts.append(tr("searches", kr['search_volume']))
            if kr.get("estimated_weekly_search_volume") is not None:
                sv_parts.append(tr("weekly_est", kr['estimated_weekly_search_volume']))
            if kr["aba_rank"] is not None:
                sv_parts.append(tr("aba", kr['aba_rank']))
            sv_cell = " · ".join(sv_parts) if sv_parts else "—"

            comp_parts = []
            if kr.get("organic_results") is not None or kr.get("sp_ad_slots") is not None:
                nat_txt = tr("integer", kr['organic_results']) if kr.get("organic_results") is not None else "—"
                paid_txt = tr("integer", kr['sp_ad_slots']) if kr.get("sp_ad_slots") is not None else "—"
                comp_parts.append(tr("organic_paid", nat_txt, paid_txt))
            if kr["top5_brand_click_share_pct"] is not None:
                comp_parts.append(tr("top_5_brands", kr['top5_brand_click_share_pct']))
            if kr.get("top5_product_click_share_pct") is not None:
                comp_parts.append(tr("top_5_products", kr['top5_product_click_share_pct']))
            elif kr["top3_click_share_pct"] is not None:
                comp_parts.append(tr("top3", kr['top3_click_share_pct']))
            if kr["ad_share_pct"] is not None:
                comp_parts.append(tr("ad_share", kr['ad_share_pct']))
            comp_cell = " · ".join(comp_parts) if comp_parts else "—"

            if kr.get("cpc_low_usd") is not None or kr.get("cpc_medium_usd") is not None or kr.get("cpc_high_usd") is not None:
                cpc_s = tr("low_median_high", _fmt_usd(kr.get('cpc_low_usd')), _fmt_usd(kr.get('cpc_medium_usd')), _fmt_usd(kr.get('cpc_high_usd')))
            elif kr["cpc_exact_usd"] is not None or kr["cpc_avg_usd"] is not None:
                cpc_s = f"{_fmt_usd(kr['cpc_exact_usd'])} / {_fmt_usd(kr['cpc_avg_usd'])}"
            else:
                cpc_s = "—"
            cat_cvr_parts = []
            if kr.get("niche_category_cvr_pct") is not None:
                cat_cvr_parts.append(tr("category_non_ad", _fmt_pct(kr['niche_category_cvr_pct'], 2)))
            if kr.get("aba_search_cvr_pct") is not None:
                cat_cvr_parts.append(tr("aba_search", _fmt_pct(kr['aba_search_cvr_pct'], 2)))
            cat_cvr_s = " / ".join(cat_cvr_parts) if cat_cvr_parts else "—"
            src_lbl = kr.get("source_tool_label") or kr.get("source_tool") or "—"
            lines.append(
                tr(
                    "keyword_row",
                    kr['keyword'],
                    _compact_win(kr['window']),
                    src_lbl,
                    sv_cell,
                    comp_cell,
                    cpc_s,
                    cat_cvr_s,
                    _fmt_pct(kr['aba_click_cvr_pct'], 2),
                    _fmt_pct(kr['listing_session_cvr_pct'], 2),
                )
            )
        lines.append("")
        # Emit concise auto-parsed Jiimore niche supplementary metrics when present (eliminates manual JSON re-reads)
        jm_extra_lines: list[str] = []
        for kr in kwc["keywords"]:
            extras = []
            if kr.get("niche_acos_pct") is not None:
                extras.append(tr("category_acos_about", kr['niche_acos_pct']))
            if kr.get("niche_return_rate_pct") is not None:
                extras.append(tr("annual_return_rate_about", kr['niche_return_rate_pct']))
            if kr.get("niche_avg_price_usd") is not None:
                extras.append(tr("niche_average_price", _fmt_usd(kr['niche_avg_price_usd'])))
            if kr.get("niche_brand_count") is not None or kr.get("niche_product_count") is not None:
                extras.append(tr("brands_products", kr.get('niche_brand_count') or '—', kr.get('niche_product_count') or '—'))
            if extras:
                jm_extra_lines.append(tr("niche_data_these_figures_describe_the_niche_not", kr['keyword'], kr.get('source_tool_label') or tr("jiimore_2"), tr("clause_separator").join(extras)))
        if jm_extra_lines:
            lines.append(tr("additional_observed_niche_metrics"))
            lines.extend(jm_extra_lines)
            lines.append("")
        if kwc.get("source_fill_audit"):
            lines.append(tr("fields_returned_by_each_source_and_period"))
            for fa in kwc["source_fill_audit"]:
                pop = tr("list_separator").join(map(display, fa["populated_metrics"])) if fa["populated_metrics"] else tr("none")
                unpop_cnt = len(fa["unpopulated_metrics"])
                unpop_preview = tr("list_separator").join(map(display, fa["unpopulated_metrics"][:4])) + (tr("fields_in_total", unpop_cnt) if unpop_cnt > 4 else "") if unpop_cnt else tr("none")
                lines.append(
                    tr("period_rows_returned_missing", fa['source_tool_label'], _compact_win(fa['window']), fa['row_count'], pop, unpop_preview)
                )
            lines.append("")
    else:
        lines.extend(
            [
                tr("no_same_market_same_period_jiimore_aba_sif"),
                "",
            ]
        )

    lines.extend(
        [
            tr("9_1_breakeven_cpc_and_launch_ad_budget"),
            "",
            tr("aba_click_conversion_and_listing_session_conversion_are"),
            "",
            tr("sku_role_observed_cpc_basis_conversion_assumption_breakeven"),
            "|---|---:|---|---:|---:|---|",
        ]
    )
    for cmp_item in ad_cmp:
        cpc_col = tr("metric_and_basis", _fmt_usd(cmp_item['observed_cpc_usd']), cmp_item.get('observed_cpc_basis') or tr("missing_2")) if cmp_item["observed_cpc_usd"] is not None else tr("pending")
        if cmp_item["caliber_comparisons"]:
            for cc in cmp_item["caliber_comparisons"]:
                hd = tr("signed_headroom", cc['cpc_headroom_usd']) if cc["cpc_headroom_usd"] is not None else "—"
                lines.append(
                    tr(
                        "breakeven_row",
                        cmp_item['asin'],
                        cmp_item['brand'],
                        cpc_col,
                        cc['caliber_label'],
                        cc['cvr_pct'],
                        _fmt_usd(cc['breakeven_cpc_usd'], 3),
                        hd,
                        _fmt_usd(cc['implied_cpa_usd']),
                        _fmt_pct(cc['implied_acos_pct']),
                        cc['verdict'],
                    )
                )
        else:
            lines.append(
                tr("click_conversion_missing_pending_pending_supply_click_cvr", cmp_item['asin'], cmp_item['brand'], cpc_col)
            )
    lines.append("")
    for cmp_item in ad_cmp:
        lines.append(tr("launch_test_budget_for", cmp_item['asin'], cmp_item['budget_note']))
    has_cpc_eval = any(
        cc.get("cpc_headroom_usd") is not None
        for cmp_item in ad_cmp
        for cc in (cmp_item.get("caliber_comparisons") or [])
    )
    if has_cpc_eval:
        pos_skus = list(
            dict.fromkeys(
                cmp_item["asin"]
                for cmp_item in ad_cmp
                for cc in (cmp_item.get("caliber_comparisons") or [])
                if cc.get("cpc_headroom_usd") is not None and cc["cpc_headroom_usd"] >= 0
            )
        )
        neg_skus = list(
            dict.fromkeys(
                cmp_item["asin"]
                for cmp_item in ad_cmp
                for cc in (cmp_item.get("caliber_comparisons") or [])
                if cc.get("cpc_headroom_usd") is not None and cc["cpc_headroom_usd"] < 0
            )
        )
        ad_basis_bits = []
        if pos_skus:
            ad_basis_bits.append(tr("has_cpc_headroom_under_the_assumed_click_conversion", tr("code_list_separator").join(pos_skus)))
        if neg_skus:
            ad_basis_bits.append(tr("observed_cpc_for_exceeds_breakeven", tr("code_list_separator").join(neg_skus)))
        lines.append(
            tr("ad_decision_organic_competition_is_and_ad_competition", kwc['natural_competition']['level'], kwc['ad_competition']['level'], tr("clause_separator").join(ad_basis_bits))
        )
    else:
        lines.append(
            tr("collect_primary_and_long_tail_cpc_and_click")
        )
    lines.append("")

    # 9.2 Cold-Start 30-Day Playbook (Head vs Long-Tail Keywords + Weak-Competitor Product Targeting ASINs)
    pb = decisions.get("cold_start_playbook") or {}
    head_terms = pb.get("head_terms") or []
    lt_terms = pb.get("long_tail_terms") or []
    pt_asins = pb.get("product_targeting_asins") or []
    lines.extend(
        [
            tr("9_2_the_first_30_days_of_search"),
            "",
        ]
    )
    if head_terms or lt_terms:
        h_str = tr("list_separator").join(
            f"`{t['keyword']}`" + (tr("cpc", _fmt_usd(t['cpc_usd'])) if t.get("cpc_usd") is not None else "")
            for t in head_terms
        ) or tr("not_broken_out")
        lt_str = tr("list_separator").join(
            f"`{t['keyword']}`" + (tr("cpc", _fmt_usd(t['cpc_usd'])) if t.get("cpc_usd") is not None else "")
            for t in lt_terms
        ) or tr("only_the_primary_term_was_collected_gather_attribute")
        lines.append(tr("keyword_mix_limit_broad_head_terms_to_small", h_str, lt_str))
    else:
        lines.append(
            tr("collect_separate_cpc_for_the_primary_term_and")
        )

    if pt_asins:
        ref_p_s = tr("near", pb['ref_price_usd']) if pb.get("ref_price_usd") else ""
        lines.extend(
            [
                tr("product_targeting_these_comparable_listings_have_ratings_4", ref_p_s),
                "",
                tr("target_asin_brand_price_monthly_units_revenue_est"),
                "|---|---:|---:|---|---|",
            ]
        )
        for pt in pt_asins:
            lines.append(
                tr("target_listing_row", pt['asin'], pt['brand'], _fmt_listing_price(pt['price_usd']), pt['monthly_units'], _fmt_listing_price(pt['monthly_revenue_usd'], 0), pt['rating'] or '—', pt['ratings_count'] if pt['ratings_count'] is not None else '—', pt['weakness'])
            )
        lines.append("")
    else:
        lines.append(tr("no_comparable_listings_met_the_low_rating_4"))

    lines.extend(
        [
            tr("30_day_plan_in_weeks_1_2_use"),
            "",
        ]
    )

    # -------------------------------------------------------------------------
    # Chapter 10: Per-SKU Compliance & Patent Verification Matrix (deduplicated when SKUs share identical morphology & status)
    # -------------------------------------------------------------------------
    lines.extend(
        [
            tr("10_compliance_and_intellectual_property", comp['marketplace']),
            "",
            f"> {comp['disclaimer']}",
            "",
        ]
    )
    total_comp_reqs = 0
    pending_comp_reqs = 0
    # Group SKUs with identical morphology + identical requirement rows to eliminate repetitive copy-paste tables
    comp_groups: list[tuple[tuple[Any, ...], list[dict[str, Any]]]] = []
    comp_group_idx: dict[tuple[Any, ...], int] = {}
    for cs in comp["per_sku"]:
        sig = (
            cs["morphology_summary"],
            tuple(
                (
                    r["requirement"],
                    r["applicability"],
                    r["required_documents"],
                    r["evidence_source"],
                    r.get("verification_status") or "",
                )
                for r in cs["requirements"]
            ),
        )
        if sig in comp_group_idx:
            comp_groups[comp_group_idx[sig]][1].append(cs)
        else:
            comp_group_idx[sig] = len(comp_groups)
            comp_groups.append((sig, [cs]))

    for idx, (_, group_skus) in enumerate(comp_groups, 1):
        rep = group_skus[0]
        if len(group_skus) == 1:
            heading = tr("10_observed_design", idx, rep['asin'], rep['brand'], rep['role'], rep['morphology_summary'])
        else:
            sku_list_str = tr("list_separator").join(f"`{s['asin']}`({s['brand']})" for s in group_skus)
            heading = tr("10_shared_checklist_for_observed_design", idx, sku_list_str, rep['morphology_summary'])
        lines.extend(
            [
                heading,
                "",
                tr("requirement_applicability_documents_or_checks_required_source_status"),
                "|---|---|---|---|---|",
            ]
        )
        for req in rep["requirements"]:
            st_txt = req.get("verification_status") or ""
            lines.append(
                report_format("| {0} | {1} | {2} | {3} | **{4}** |", req['requirement'], req['applicability'], req['required_documents'], req['evidence_source'], st_txt)
            )
        lines.append("")
        for s in group_skus:
            for req in s["requirements"]:
                total_comp_reqs += 1
                st_txt = req.get("verification_status") or ""
                if any(k in st_txt for k in ("待", "未", "缺")):
                    pending_comp_reqs += 1

    lines.extend(
        [
            tr("release_decision_of_checks_still_need_supplier_evidence", total_comp_reqs, pending_comp_reqs, comp['marketplace']),
            tr("request_original_test_reports_and_a_professional_freedom", comp['marketplace']),
            "",
        ]
    )

    if social_data is not None:
        lines.append(sf_mod.render_social_chapter_md(social_data))
        lines.append("")

    return "\n".join(lines).strip() + "\n"
