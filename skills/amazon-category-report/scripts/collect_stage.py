#!/usr/bin/env python3
"""Blank-input Setall AIsa MCP collection stage planner, raw ingester, and verifier.

This script NEVER calls external APIs or models. It turns a blank user request
(keyword + marketplace) into deterministic AIsa MCP call payloads for Setall's
built-in `aisa_quote` / `aisa_run` tools, persists each returned JSON payload
under `<run-dir>/raw/` with a strict `run-manifest.json`, validates freshness
and keyword alignment (rejecting stale/cross-keyword reuse), and computes exact
next-stage ASIN batches (Keepa parent lookup, SIF self-parent fallback,
showVariation=Y child-sales probes, and priority detail-page verification for
top-20 & high-ticket unknown items).

Zero external dependencies (Python 3 standard library only).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
from collections import Counter, defaultdict
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

# Allow importing classification helpers from sibling build_first_batch.py.
_SCRIPT_DIR = Path(__file__).resolve().parent
if str(_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_DIR))

MARKETPLACE_CONFIG: dict[str, dict[str, str]] = {
    "US": {"keepa_domain": "1", "amazon_domain": "amazon.com", "sif_country": "US", "label_zh": "美国站"},
    "UK": {"keepa_domain": "2", "amazon_domain": "amazon.co.uk", "sif_country": "UK", "label_zh": "英国站"},
    "DE": {"keepa_domain": "3", "amazon_domain": "amazon.de", "sif_country": "DE", "label_zh": "德国站"},
    "FR": {"keepa_domain": "4", "amazon_domain": "amazon.fr", "sif_country": "FR", "label_zh": "法国站"},
    "JP": {"keepa_domain": "5", "amazon_domain": "amazon.co.jp", "sif_country": "JP", "label_zh": "日本站"},
    "CA": {"keepa_domain": "6", "amazon_domain": "amazon.ca", "sif_country": "CA", "label_zh": "加拿大站"},
    "IT": {"keepa_domain": "8", "amazon_domain": "amazon.it", "sif_country": "IT", "label_zh": "意大利站"},
    "ES": {"keepa_domain": "9", "amazon_domain": "amazon.es", "sif_country": "ES", "label_zh": "西班牙站"},
}

DEFAULT_TOOLS: dict[str, str] = {
    "sellersprite_search": "post_linkfox_apis_v1_linkfox_sellersprite_productsearch",
    "keepa_product": "get_keepa_apis_v1_keepa_product",
    "sif_asinkeywords": "post_linkfox_apis_v1_linkfox_sif_asinkeywords",
    "amazon_detail": "post_linkfox_apis_v1_linkfox_amazon_product_detail",
    # Stage-2 catalog-discoverable candidate hints ONLY (field fill rate unverified;
    # ALWAYS run dynamic `aisa_search` + `aisa_get_schema` before quoting/running!).
    "amazon_reviews": "post_linkfox_apis_v1_linkfox_amazon_reviews_list",
    "sif_keyword_overview": "post_linkfox_apis_v1_linkfox_sif_keywordoverview",
    "jiimore_niche_info": "post_linkfox_apis_v1_linkfox_jiimore_getnicheinfo_8885d9",
    "alibaba_1688_listings": "get_aisa_commerce_apis_v1_commerce_alibaba_1688_listings",
    "alibaba_1688_detail": "get_aisa_commerce_apis_v1_commerce_alibaba_1688_l_9fe25e",
}

# Canonical supplemental track queries for the `travel_vacuum_bags` profile.
# Matches the verified historical口径 (hanging garment, digital display pump, high-ticket integrated cubes)
# while ALWAYS executing through the current run's Setall AIsa MCP.
TRAVEL_VACUUM_SUPPLEMENTAL_QUERIES: list[dict[str, Any]] = [
    {
        "call_id": "hanging",
        "track_id": "hanging_garment",
        "keyword": "hanging vacuum storage bags for clothes",
        "minPrice": None,
        "size": 10,
    },
    {
        "call_id": "display",
        "track_id": "digital_high_pressure_pump",
        "keyword": "travel vacuum bags digital display pump",
        "minPrice": None,
        "size": 10,
    },
    {
        "call_id": "integrated",
        "track_id": "premium_integrated_system",
        "keyword": "vacuum packing cubes",
        "minPrice": 70,
        "size": 10,
    },
]
_SUPP_BY_CALL_ID = {q["call_id"]: q for q in TRAVEL_VACUUM_SUPPLEMENTAL_QUERIES}
_SUPP_BY_KEYWORD = {q["keyword"].strip().lower(): q for q in TRAVEL_VACUUM_SUPPLEMENTAL_QUERIES}

STAGE1_STAGES = {
    "primary_search",
    "keepa_identity",
    "keepa_reverse_parents",
    "sif_identity",
    "variation_probe",
    "detail_verification",
    "supplemental_search",
}

STAGE2_STAGES = {
    "supplier_quotes",
    "merchant_assumptions",
    "negative_reviews",
    "keyword_competition",
    "compliance_checks",
    "social_feedback",
}

VALID_STAGES = STAGE1_STAGES | STAGE2_STAGES

MANIFEST_FILENAME = "run-manifest.json"


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _normalize_kw(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip().lower())


def _chunk(items: list[str], size: int) -> list[list[str]]:
    return [items[i : i + size] for i in range(0, len(items), size)]


def load_manifest(run_dir: Path) -> dict[str, Any]:
    path = run_dir / MANIFEST_FILENAME
    if not path.exists():
        raise FileNotFoundError(
            f"Missing {MANIFEST_FILENAME} in {run_dir}. Run `collect_stage.py init` first for a fresh blank-input run."
        )
    return json.loads(path.read_text(encoding="utf-8"))


def save_manifest(run_dir: Path, manifest: dict[str, Any]) -> Path:
    path = run_dir / MANIFEST_FILENAME
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return path


def build_stage1_calls(
    keyword: str,
    marketplace: str,
    *,
    pages: int = 2,
    page_size: int = 100,
    tools: dict[str, str] | None = None,
) -> list[dict[str, Any]]:
    tool_name = (tools or DEFAULT_TOOLS)["sellersprite_search"]
    calls: list[dict[str, Any]] = []
    for page in range(1, pages + 1):
        calls.append(
            {
                "tool": tool_name,
                "arguments": {
                    "body": {
                        "keyword": keyword,
                        "marketplace": marketplace,
                        "dataSnapshotMonth": "nearly",
                        "showVariation": "N",
                        "page": page,
                        "size": page_size,
                        "order": {"field": "total_units", "desc": "true"},
                    }
                },
            }
        )
    return calls


def init_run(
    run_dir: Path,
    *,
    keyword: str,
    marketplace: str = "US",
    collection_date: str = "",
    category_label: str = "",
    pages: int = 2,
    page_size: int = 100,
    top_n: int = 100,
    force: bool = False,
) -> dict[str, Any]:
    mp = marketplace.strip().upper()
    if mp not in MARKETPLACE_CONFIG:
        raise ValueError(f"Unsupported marketplace '{marketplace}'. Supported: {', '.join(sorted(MARKETPLACE_CONFIG))}")
    kw = keyword.strip()
    if not kw:
        raise ValueError("keyword must be non-empty")
    manifest_path = run_dir / MANIFEST_FILENAME
    if manifest_path.exists() and not force:
        raise FileExistsError(
            f"{manifest_path} already exists. Use a fresh run directory for a new collection (or pass --force to reinitialize)."
        )

    col_date = collection_date.strip() or date.today().isoformat()
    raw_dir = run_dir / "raw"
    raw_dir.mkdir(parents=True, exist_ok=True)
    run_id = hashlib.sha256(f"{mp}|{kw}|{col_date}|{_utc_now_iso()}".encode("utf-8")).hexdigest()[:12]

    manifest: dict[str, Any] = {
        "schema_version": "waka-aisa-run-v1",
        "run_id": run_id,
        "created_at_utc": _utc_now_iso(),
        "keyword": kw,
        "category_label": category_label.strip() or kw,
        "marketplace": mp,
        "marketplace_config": MARKETPLACE_CONFIG[mp],
        "collection_date": col_date,
        "target_top_n": top_n,
        "primary_pages_planned": pages,
        "page_size": page_size,
        "tools": dict(DEFAULT_TOOLS),
        "ingested_files": [],
    }
    save_manifest(run_dir, manifest)

    stage1_calls = build_stage1_calls(kw, mp, pages=pages, page_size=page_size)
    return {
        "run_id": run_id,
        "run_dir": str(run_dir),
        "manifest_path": str(manifest_path),
        "next_stage": "primary_search",
        "instructions": (
            "1) Run aisa_search / aisa_get_schema only if verifying current tool names; "
            "2) Call aisa_quote with `calls` below; "
            "3) After confirmation (if needed), call aisa_run with the exact same `calls`; "
            "4) Persist the full JSON (copy `saved` path if truncated, or write returned JSON) via `collect_stage.py ingest --stage primary_search`."
        ),
        "calls": stage1_calls,
    }


def build_supplemental_calls(
    queries: list[dict[str, Any]],
    marketplace: str,
    *,
    tools: dict[str, str] | None = None,
) -> list[dict[str, Any]]:
    tool_name = (tools or DEFAULT_TOOLS)["sellersprite_search"]
    calls: list[dict[str, Any]] = []
    for q in queries:
        body: dict[str, Any] = {
            "keyword": q["keyword"],
            "marketplace": marketplace,
            "dataSnapshotMonth": "nearly",
            "showVariation": "N",
            "page": 1,
            "size": int(q.get("size") or 10),
            "order": {"field": "total_units", "desc": "true"},
        }
        if q.get("minPrice") is not None:
            body["minPrice"] = q["minPrice"]
        calls.append({"tool": tool_name, "arguments": {"body": body}})
    return calls


def _resolve_supplemental_records(
    calls: list[dict[str, Any]],
    meta_extra: dict[str, Any],
    pending_queries: list[dict[str, Any]],
    fallback_label: str,
) -> list[dict[str, Any]]:
    """Resolve per-call supplemental query identity (including successful 0-product calls)."""
    meta_queries = meta_extra.get("queries") if isinstance(meta_extra.get("queries"), list) else []
    records: list[dict[str, Any]] = []
    used_pending_ids: set[str] = set()

    for idx, c in enumerate(calls):
        is_ok = c.get("ok") is not False
        data = c.get("data") if isinstance(c.get("data"), dict) else {}
        prods = data.get("products") if isinstance(data.get("products"), list) else []
        req_body = (c.get("arguments") or {}).get("body") if isinstance(c.get("arguments"), dict) else {}
        req_body = req_body if isinstance(req_body, dict) else {}

        mq = meta_queries[idx] if idx < len(meta_queries) and isinstance(meta_queries[idx], dict) else {}
        raw_cid = str(
            mq.get("call_id")
            or (meta_extra.get("call_id") if len(calls) == 1 else "")
            or c.get("call_id")
            or (fallback_label if len(calls) == 1 and fallback_label in _SUPP_BY_CALL_ID else "")
            or ""
        ).strip()

        raw_kw = str(
            mq.get("keyword")
            or (meta_extra.get("keyword") if len(calls) == 1 else "")
            or req_body.get("keyword")
            or data.get("keyword")
            or (prods[0].get("keyword") if prods and isinstance(prods[0], dict) else "")
            or ""
        ).strip()

        raw_min_price = mq.get("minPrice")
        if raw_min_price is None and len(calls) == 1 and "minPrice" in meta_extra:
            raw_min_price = meta_extra.get("minPrice")
        if raw_min_price is None and "minPrice" in req_body:
            raw_min_price = req_body.get("minPrice")

        # Match canonical supplemental query by call_id or normalized keyword
        canon = _SUPP_BY_CALL_ID.get(raw_cid) or _SUPP_BY_KEYWORD.get(_normalize_kw(raw_kw))

        # Positional fallback to pending_supplemental_queries when Setall omits keyword on empty results
        if canon is None and pending_queries:
            if len(calls) == len(pending_queries):
                cand = pending_queries[idx]
                if cand.get("call_id") not in used_pending_ids:
                    canon = cand
            elif idx < len(pending_queries) and pending_queries[idx].get("call_id") not in used_pending_ids and not raw_cid and not raw_kw:
                canon = pending_queries[idx]

        final_cid = (canon["call_id"] if canon else raw_cid) or f"{fallback_label or 'supp'}-{idx + 1}"
        final_kw = (canon["keyword"] if canon and not raw_kw else raw_kw) or (canon["keyword"] if canon else "")
        final_min_price = raw_min_price if raw_min_price is not None else (canon.get("minPrice") if canon else None)
        if canon and canon.get("call_id"):
            used_pending_ids.add(canon["call_id"])

        records.append(
            {
                "call_index": idx,
                "call_id": final_cid,
                "track_id": canon.get("track_id", "") if canon else "",
                "keyword": final_kw,
                "minPrice": final_min_price,
                "ok": is_ok,
                "returned_count": len(prods),
                "total_matched": data.get("total"),
            }
        )
    return records


def _extract_waka_calls(payload: Any, *, allow_workspace_json: bool = False) -> list[dict[str, Any]]:
    """Extract normalized call entries from real Setall `aisa_run` output, direct Linkfox envelope, or Stage-2 workspace JSON."""
    if isinstance(payload, dict):
        # 1) Native Setall `aisa_run` output: { ok, untrusted?, calls: [{ tool, ok, data, costUsd? }] }
        if isinstance(payload.get("calls"), list):
            return [c for c in payload["calls"] if isinstance(c, dict)]
        # 2) Batch wrapper with response.results: [{ tool, successful, data, request_id, ... }]
        resp = payload.get("response")
        if isinstance(resp, dict) and isinstance(resp.get("results"), list):
            out = []
            for r in resp["results"]:
                if isinstance(r, dict):
                    out.append(
                        {
                            "tool": r.get("tool", ""),
                            "ok": bool(r.get("successful", True)),
                            "data": r.get("data"),
                            "request_id": r.get("request_id"),
                            "call_id": r.get("call_id"),
                            "costUsd": (
                                round(r["customer_cost_micros_usd"] / 1_000_000.0, 6)
                                if isinstance(r.get("customer_cost_micros_usd"), (int, float))
                                else None
                            ),
                        }
                    )
            return out
        # 3) Single call object { tool, ok, data }
        if "data" in payload and ("tool" in payload or "ok" in payload):
            return [payload]
        # 4) Bare Linkfox data object ({ products: [...] } or { isParentAsin: ... })
        if "products" in payload or "isParentAsin" in payload:
            return [{"tool": "", "ok": True, "data": payload}]
        # 5) Stage-2 structured workspace JSON (merchant assumptions, normalized quotes, reviews, keywords, compliance)
        if allow_workspace_json:
            return [{"tool": "workspace_json", "ok": True, "data": payload}]
    if isinstance(payload, list) and allow_workspace_json:
        return [{"tool": "workspace_json", "ok": True, "data": payload}]
    raise ValueError("Unsupported AIsa JSON payload shape; expected Setall `aisa_run` output `{ ok, calls: [...] }`.")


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
    val = str(raw or "").strip().lower()
    if val in _DOMAIN_CODE_TO_MP:
        return _DOMAIN_CODE_TO_MP[val]
    if val:
        return val.upper()
    dc = str(domain_code or "").strip().lower()
    return _DOMAIN_CODE_TO_MP.get(dc, dc.upper() if dc else "")


def _unwrap_linkfox_envelope(data: Any) -> tuple[Any, str | None]:
    """Unwrap nested Linkfox envelopes (e.g. `response.data.data` or `data.data`) and surface non-200 errcode."""
    cur = data
    err_reason: str | None = None
    for _ in range(3):
        if not isinstance(cur, dict):
            break
        if "errcode" in cur and cur.get("errcode") is not None:
            ec = str(cur.get("errcode")).strip()
            if ec not in {"200", "0"}:
                msg = str(cur.get("errmsg") or cur.get("message") or cur.get("msg") or "").strip()
                err_reason = f"errcode={ec}" + (f" ({msg})" if msg else "")
        if isinstance(cur.get("response"), dict) and "data" in cur["response"]:
            cur = cur["response"]["data"]
            continue
        if isinstance(cur.get("data"), dict) and any(k in cur["data"] for k in ("data", "list", "items", "records", "reviews", "keywords", "nicheList", "nicheInfo", "errcode")):
            cur = cur["data"]
            continue
        break
    return cur, err_reason


def _extract_period_window(obj: Any) -> str:
    if not isinstance(obj, dict):
        return ""
    for k in ("window", "data_window", "dataWindow", "snapshotMonth", "dateRange", "period", "statDate"):
        val = str(obj.get(k) or "").strip()
        if val:
            return val
    start = str(obj.get("dataPeriodStartDate") or obj.get("startDate") or "").strip()
    end = str(obj.get("dataPeriodEndDate") or obj.get("endDate") or "").strip()
    if start and end:
        return f"{start}~{end}"
    return start or end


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


def _validate_stage2_payload(
    stage: str,
    calls: list[dict[str, Any]],
    manifest: dict[str, Any],
    meta_extra: dict[str, Any],
) -> None:
    """Enforce strict Linkfox errcode=200, same-marketplace, same-window, and anti-unmatched guards at ingest time."""
    run_mp = str(manifest.get("marketplace") or "US").strip().upper()
    if stage == "keyword_competition":
        total_rows = 0
        valid_rows = 0
        errors: list[str] = []
        biz_errors: list[str] = []
        for c in calls:
            unwrapped, biz_err = _unwrap_linkfox_envelope(c.get("data"))
            if biz_err:
                biz_errors.append(biz_err)
                continue
            data = unwrapped
            arg_mp = _extract_call_arg_mp(c)
            call_mp = ""
            call_win = ""
            rows: list[dict[str, Any]] = []
            if isinstance(data, dict):
                call_mp = _norm_mp_code(data.get("marketplace") or data.get("country") or data.get("site"), data.get("domainCode")) or arg_mp
                call_win = _extract_period_window(data)
                for key in ("keywords", "rows", "keywordList", "nicheList", "list", "items", "records", "data"):
                    if isinstance(data.get(key), list):
                        rows = [r for r in data[key] if isinstance(r, dict)]
                        break
                if not rows and isinstance(data.get("nicheInfo"), list):
                    rows = [r for r in data["nicheInfo"] if isinstance(r, dict)]
                elif not rows and isinstance(data.get("nicheInfo"), dict):
                    rows = [data["nicheInfo"]]
                elif not rows:
                    rows = [data]
            elif isinstance(data, list):
                call_mp = arg_mp
                rows = [r for r in data if isinstance(r, dict)]
            for r in rows:
                total_rows += 1
                mp = _norm_mp_code(
                    r.get("marketplace") or r.get("country") or r.get("site") or call_mp or meta_extra.get("marketplace"),
                    r.get("domainCode"),
                )
                win = _extract_period_window(r) or call_win or str(meta_extra.get("window") or "").strip()
                if not mp or mp != run_mp:
                    errors.append(f"marketplace={mp or 'missing'} (expected {run_mp})")
                    continue
                if not win:
                    errors.append("missing window")
                    continue
                valid_rows += 1
        if biz_errors and total_rows == 0:
            raise ValueError(f"Refusing to ingest keyword_competition: upstream business error ({'; '.join(biz_errors[:3])}).")
        if total_rows > 0 and valid_rows == 0:
            raise ValueError(
                f"Refusing to ingest keyword_competition: all {total_rows} rows failed same-marketplace/window validation ({'; '.join(errors[:3])})."
            )
    elif stage == "negative_reviews":
        total_rows = 0
        wrong_mp = 0
        biz_errors = []
        for c in calls:
            unwrapped, biz_err = _unwrap_linkfox_envelope(c.get("data"))
            if biz_err:
                biz_errors.append(biz_err)
                continue
            arg_mp = _extract_call_arg_mp(c)
            data = unwrapped
            rows = []
            if isinstance(data, dict):
                for key in ("reviews", "items", "list", "records", "data"):
                    if isinstance(data.get(key), list):
                        rows = [r for r in data[key] if isinstance(r, dict)]
                        break
            elif isinstance(data, list):
                rows = [r for r in data if isinstance(r, dict)]
            for r in rows:
                total_rows += 1
                mp = _norm_mp_code(r.get("marketplace") or meta_extra.get("marketplace"), r.get("domainCode")) or arg_mp or run_mp
                if mp != run_mp:
                    wrong_mp += 1
        if biz_errors and total_rows == 0:
            raise ValueError(f"Refusing to ingest negative_reviews: upstream business error ({'; '.join(biz_errors[:3])}).")
        if total_rows > 0 and wrong_mp == total_rows:
            raise ValueError(
                f"Refusing to ingest negative_reviews: all {total_rows} review rows belong to another marketplace (expected {run_mp})."
            )
    elif stage == "supplier_quotes":
        total_q = 0
        wrong_mp = 0
        for c in calls:
            unwrapped, _ = _unwrap_linkfox_envelope(c.get("data"))
            data = unwrapped
            quotes: list[dict[str, Any]] = []
            if isinstance(data, dict):
                for key in ("quotes", "offers", "listings", "items", "products", "data"):
                    if isinstance(data.get(key), list):
                        quotes = [q for q in data[key] if isinstance(q, dict)]
                        break
                if not quotes and ("unit_price" in data or "price" in data or "price_tiers" in data or "priceRanges" in data or "fields" in data):
                    quotes = [data]
            elif isinstance(data, list):
                quotes = [q for q in data if isinstance(q, dict)]
            for q in quotes:
                total_q += 1
                q_mp = _norm_mp_code(q.get("marketplace") or meta_extra.get("marketplace"), q.get("domainCode")) or run_mp
                if q_mp != run_mp:
                    wrong_mp += 1
        if total_q > 0 and wrong_mp == total_q:
            raise ValueError(
                f"Refusing to ingest supplier_quotes: all {total_q} quotes target another marketplace (expected {run_mp})."
            )
    elif stage == "social_feedback":
        valid_platforms = {"reddit", "tiktok", "youtube"}
        valid_statuses = {"ok", "empty", "unavailable", "error"}
        seen_valid = 0
        errors_sf: list[str] = []
        for c in calls:
            data = c.get("data")
            if not isinstance(data, dict):
                errors_sf.append("call.data must be an object")
                continue
            plat = str(data.get("platform") or meta_extra.get("platform") or "").strip().lower()
            # Allow standalone generic evidence_cards payloads without a platform field
            if not plat and isinstance(data.get("evidence_cards"), list) and len(data["evidence_cards"]) > 0:
                seen_valid += 1
                continue
            if plat not in valid_platforms:
                errors_sf.append(f"unsupported platform '{plat or 'missing'}' (expected reddit|tiktok|youtube)")
                continue
            st = str(data.get("status") or "").strip().lower()
            if st and st not in valid_statuses:
                errors_sf.append(f"unsupported status '{st}' on {plat}")
                continue
            rmode = str(data.get("record_mode") or data.get("summary_mode") or "records").strip().lower()
            if (rmode == "authorized_historical_summary" or data.get("authorized_historical_summary") is not None) and data.get("user_authorized") is not True:
                raise ValueError(
                    f"Refusing to ingest unauthorized historical summary for social_feedback ({plat}): requires explicit user_authorized=true."
                )
            seen_valid += 1
        if seen_valid == 0:
            raise ValueError(
                f"Refusing to ingest social_feedback: no valid reddit/tiktok/youtube calls or evidence_cards ({'; '.join(errors_sf[:3])})."
            )


def _extract_social_platform_statuses(run_dir: Path, manifest: dict[str, Any]) -> dict[str, str]:
    """Summarize verified social_feedback coverage per platform (`ok` | `empty` | `unavailable` | `uncollected`)."""
    rank = {"uncollected": 0, "unavailable": 1, "empty": 2, "ok": 3}
    out = {"reddit": "uncollected", "tiktok": "uncollected", "youtube": "uncollected"}
    for item in manifest.get("ingested_files") or []:
        if item.get("stage") != "social_feedback":
            continue
        cached = item.get("social_platforms_status")
        if isinstance(cached, dict) and cached:
            for p, st in cached.items():
                if p in out and rank.get(st, 0) > rank.get(out[p], 0):
                    out[p] = st
            continue
        rel = item.get("relative_path", "")
        fpath = run_dir / rel
        if not fpath.exists():
            continue
        try:
            payload = json.loads(fpath.read_text(encoding="utf-8"))
        except Exception:
            continue
        meta = item.get("meta") or {}
        for c in _extract_waka_calls(payload, allow_workspace_json=True):
            data = c.get("data")
            if not isinstance(data, dict):
                continue
            plat = str(data.get("platform") or meta.get("platform") or "").strip().lower()
            if plat not in out:
                continue
            raw_st = str(data.get("status") or "").strip().lower()
            if c.get("ok") is False or raw_st in {"unavailable", "error"}:
                eff = "unavailable"
            elif raw_st == "empty" or (isinstance(data.get("records"), list) and len(data["records"]) == 0 and data.get("user_authorized") is not True):
                eff = "empty"
            else:
                eff = "ok"
            if rank.get(eff, 0) > rank.get(out[plat], 0):
                out[plat] = eff
    return out


def ingest_stage(
    run_dir: Path,
    *,
    stage: str,
    source_path: Path,
    label: str = "",
    meta_json: str = "",
    allow_keyword_mismatch: bool = False,
) -> dict[str, Any]:
    if stage not in VALID_STAGES:
        raise ValueError(f"Unknown stage '{stage}'. Allowed: {', '.join(sorted(VALID_STAGES))}")
    manifest = load_manifest(run_dir)
    if not source_path.exists():
        raise FileNotFoundError(f"Source JSON does not exist: {source_path}")

    raw_payload = json.loads(source_path.read_text(encoding="utf-8"))
    if isinstance(raw_payload, dict) and raw_payload.get("truncated") is True and raw_payload.get("saved"):
        raise ValueError(
            f"Input {source_path} is a truncated preview! Ingest the full saved file instead: {raw_payload['saved']}"
        )

    calls = _extract_waka_calls(raw_payload, allow_workspace_json=(stage in STAGE2_STAGES))
    if not calls:
        raise ValueError(f"No call results found in {source_path}")

    ok_calls = [c for c in calls if c.get("ok") is not False]
    if stage == "social_feedback":
        # Allow recording explicit platform unavailability (`status: "unavailable"`) as honest provenance
        social_valid_calls = [
            c
            for c in calls
            if c.get("ok") is not False
            or (isinstance(c.get("data"), dict) and str(c["data"].get("status") or "").strip().lower() in {"unavailable", "error"})
        ]
        if not social_valid_calls:
            raise ValueError(f"All calls in {source_path} failed without explicit social status.")
        calls_to_validate = social_valid_calls
    else:
        if not ok_calls:
            raise ValueError(f"All calls in {source_path} failed (`ok: false`). Do not ingest failed payloads as evidence.")
        calls_to_validate = ok_calls

    meta_extra = json.loads(meta_json) if meta_json.strip() else {}
    if stage in STAGE2_STAGES:
        _validate_stage2_payload(stage, calls_to_validate, manifest, meta_extra)

    # Strict keyword check for primary_search so stale / another-category JSON cannot sneak in!
    manifest_kw = _normalize_kw(manifest["keyword"])
    observed_keywords: set[str] = set()
    product_rows = 0
    for c in ok_calls:
        data = c.get("data") or {}
        if isinstance(data, dict):
            kw = data.get("keyword")
            if kw:
                observed_keywords.add(_normalize_kw(str(kw)))
            prods = data.get("products")
            if isinstance(prods, list):
                product_rows += len(prods)
                for p in prods[:5]:
                    if isinstance(p, dict) and p.get("keyword"):
                        observed_keywords.add(_normalize_kw(str(p["keyword"])))

    if stage == "primary_search" and not allow_keyword_mismatch:
        if observed_keywords and manifest_kw not in observed_keywords:
            raise ValueError(
                f"Keyword mismatch! Manifest expects '{manifest['keyword']}', but payload contains {sorted(observed_keywords)}. "
                "Refusing to substitute evidence from another keyword."
            )
        if product_rows == 0:
            raise ValueError("Primary search payload contains 0 products; cannot ingest empty search result.")
    existing_same_stage = [f for f in manifest["ingested_files"] if f.get("stage") == stage]
    seq = len(existing_same_stage) + 1
    safe_label = re.sub(r"[^a-zA-Z0-9_-]+", "-", label.strip()).strip("-")
    dest_name = f"{stage}-{seq:02d}{('-' + safe_label) if safe_label else ''}.json"
    dest_path = run_dir / "raw" / dest_name
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source_path, dest_path)

    total_cost = sum(float(c.get("costUsd") or 0.0) for c in calls if isinstance(c.get("costUsd"), (int, float)))
    supp_records: list[dict[str, Any]] = []
    queried_supp_ids: list[str] = []
    if stage == "supplemental_search":
        pending = list(manifest.get("pending_supplemental_queries") or [])
        supp_records = _resolve_supplemental_records(calls, meta_extra, pending, safe_label)
        # Successful empty calls (ok=True, returned_count=0) MUST be registered as queried so plan-next never repeats them.
        queried_supp_ids = [r["call_id"] for r in supp_records if r.get("ok")]
        if pending and queried_supp_ids:
            done_set = set(queried_supp_ids)
            manifest["pending_supplemental_queries"] = [q for q in pending if q.get("call_id") not in done_set]

    entry: dict[str, Any] = {
        "stage": stage,
        "label": safe_label or f"{stage}-{seq:02d}",
        "relative_path": f"raw/{dest_name}",
        "ingested_at_utc": _utc_now_iso(),
        "source_origin": str(source_path),
        "sha256": _sha256_file(dest_path),
        "bytes": dest_path.stat().st_size,
        "call_count": len(calls),
        "ok_call_count": len(ok_calls),
        "product_rows": product_rows,
        "observed_keywords": sorted(observed_keywords),
        "reported_cost_usd": round(total_cost, 6),
        "meta": meta_extra,
    }
    if stage == "supplemental_search":
        entry["supplemental_query_records"] = supp_records
        entry["queried_supplemental_ids"] = queried_supp_ids
    if stage == "social_feedback":
        plat_st: dict[str, str] = {}
        rank_sf = {"unavailable": 1, "empty": 2, "ok": 3}
        for c in calls_to_validate:
            d = c.get("data") if isinstance(c.get("data"), dict) else {}
            pl = str(d.get("platform") or meta_extra.get("platform") or "").strip().lower()
            if pl not in {"reddit", "tiktok", "youtube"}:
                continue
            rst = str(d.get("status") or "").strip().lower()
            if c.get("ok") is False or rst in {"unavailable", "error"}:
                eff = "unavailable"
            elif rst == "empty" or (isinstance(d.get("records"), list) and len(d["records"]) == 0 and d.get("user_authorized") is not True):
                eff = "empty"
            else:
                eff = "ok"
            if rank_sf.get(eff, 0) > rank_sf.get(plat_st.get(pl, ""), 0):
                plat_st[pl] = eff
        entry["social_platforms_status"] = plat_st

    manifest["ingested_files"].append(entry)
    save_manifest(run_dir, manifest)

    return {
        "status": "ingested",
        "stage": stage,
        "saved_to": str(dest_path),
        "entry": entry,
    }


def _extract_verified_supplemental_ids_from_item(
    run_dir: Path,
    item: dict[str, Any],
) -> tuple[set[str], list[str]]:
    """Extract canonical queried supplemental IDs from an ingested manifest entry and its SHA256-verified raw payload.

    Supports both newly-ingested entries (`queried_supplemental_ids` / `supplemental_query_records`)
    and already-paid live-run entries created before those fields existed (`meta: {}`, `observed_keywords`,
    raw `{calls: [{tool, ok: true, costUsd, data: {keyword, products, ...}}, ...]}` where 0-product
    calls still preserve `data.keyword`). Never trusts unverified/tampered files.
    """
    found: set[str] = set()
    errs: list[str] = []
    if item.get("stage") != "supplemental_search":
        return found, errs

    rel = item.get("relative_path", "")
    fpath = run_dir / rel
    if not fpath.exists():
        errs.append(f"Missing ingested file: {rel}")
        return found, errs
    expected_sha = item.get("sha256")
    if expected_sha and _sha256_file(fpath) != expected_sha:
        errs.append(f"SHA256 mismatch on {rel} (file was modified after ingest)")
        return found, errs

    # 1) Explicit new-format records (if present)
    for cid in item.get("queried_supplemental_ids") or []:
        c_str = str(cid).strip()
        if c_str:
            found.add(c_str)
    for rec in item.get("supplemental_query_records") or []:
        if isinstance(rec, dict) and rec.get("ok") is not False and rec.get("call_id"):
            found.add(str(rec["call_id"]).strip())

    # 2) Direct inspection of SHA256-verified raw response calls (handles older manifests with meta={})
    try:
        raw_payload = json.loads(fpath.read_text(encoding="utf-8"))
        calls = _extract_waka_calls(raw_payload)
    except Exception:
        calls = []

    for c in calls:
        if not isinstance(c, dict) or c.get("ok") is False:
            continue
        data = c.get("data") if isinstance(c.get("data"), dict) else {}
        prods = data.get("products") if isinstance(data.get("products"), list) else []
        req_body = (c.get("arguments") or {}).get("body") if isinstance(c.get("arguments"), dict) else {}
        req_body = req_body if isinstance(req_body, dict) else {}

        raw_cid = str(c.get("call_id") or "").strip()
        if raw_cid in _SUPP_BY_CALL_ID:
            found.add(raw_cid)
            continue

        raw_kw = _normalize_kw(
            str(
                req_body.get("keyword")
                or data.get("keyword")
                or (prods[0].get("keyword") if prods and isinstance(prods[0], dict) else "")
                or ""
            )
        )
        if raw_kw in _SUPP_BY_KEYWORD:
            found.add(_SUPP_BY_KEYWORD[raw_kw]["call_id"])

    return found, errs


def _collect_stage_state(run_dir: Path) -> dict[str, Any]:
    """Read current ingested raw files to determine what still needs to be collected."""
    import build_first_batch as bfb  # local sibling import

    manifest = load_manifest(run_dir)
    evidence = bfb.load_manifest_evidence(run_dir)
    primary_products = evidence["page1"] + evidence["page2"]
    seen_asins: list[str] = []
    seen_set: set[str] = set()
    product_by_asin: dict[str, dict[str, Any]] = {}
    for p in primary_products:
        asin = bfb.clean_text(p.get("asin"))
        if asin and asin not in seen_set:
            seen_set.add(asin)
            seen_asins.append(asin)
            product_by_asin[asin] = p

    keepa_map = evidence["keepa_map"]
    sif_identity = evidence["sif_identity"]
    detail_map = evidence["detail_verification_map"]
    child_sales_map = evidence["child_sales_map"]
    parent_reverse = evidence["parent_reverse_variations"]

    missing_keepa = [a for a in seen_asins if a not in keepa_map]

    # Identify in-category items whose Keepa parent is null and not yet SIF-verified
    need_sif: list[str] = []
    parent_groups: dict[str, list[str]] = defaultdict(list)
    for a in seen_asins:
        p = product_by_asin[a]
        ex_code, _ = bfb.classify_category_exclusion(p, profile=evidence.get("category_profile", "generic"))
        k_entry = keepa_map.get(a)
        k_parent = bfb.clean_text(k_entry.get("parent")) if k_entry else ""
        if k_parent:
            parent_groups[k_parent].append(a)
        elif ex_code is None and a in keepa_map and a not in sif_identity:
            need_sif.append(a)

    conflict_parents = sorted(p for p, members in parent_groups.items() if len(members) > 1)
    missing_reverse_parents = [p for p in conflict_parents if p not in parent_reverse]

    # Identify priority ambiguous ASINs for detail verification:
    # MUST cover TOP-20 unknown items AND high-ticket (>= $40) unknown items in-category!
    profile = evidence.get("category_profile", "generic")
    priority_detail_asins: list[str] = []
    eligible_rank = 0
    for a in seen_asins:
        p = product_by_asin[a]
        ex_code, _ = bfb.classify_category_exclusion(p, profile=profile)
        if ex_code is not None:
            continue
        k_entry = keepa_map.get(a)
        k_parent = bfb.clean_text(k_entry.get("parent")) if k_entry else ""
        is_resolved = bool(k_parent) or bool(sif_identity.get(a, {}).get("isParentAsin") is True)
        if not is_resolved:
            continue
        if k_parent and len(parent_groups[k_parent]) > 1:
            continue
        eligible_rank += 1
        if eligible_rank > manifest.get("target_top_n", 100):
            continue
        tinfo = bfb.classify_track(p, detail_map.get(a), profile=profile)
        price = bfb.to_float(p.get("price")) or 0.0
        if tinfo["track_id"] == "unknown" and a not in detail_map:
            if eligible_rank <= 20 or price >= 40.0:
                priority_detail_asins.append(a)

    # Determine which canonical supplemental queries have already been successfully queried
    # from SHA256-verified raw responses & manifest records (including older live-run manifests with meta={})
    # so already-paid queries (even 0-product ones) are NEVER re-bought.
    queried_supp_ids: set[str] = set()
    for item in manifest.get("ingested_files") or []:
        if item.get("stage") != "supplemental_search":
            continue
        item_ids, _ = _extract_verified_supplemental_ids_from_item(run_dir, item)
        queried_supp_ids.update(item_ids)
    for sq in (evidence.get("provenance") or {}).get("supplemental_queries") or []:
        cid = str(sq.get("call_id") or "").strip()
        kw = _normalize_kw(str(sq.get("keyword") or ""))
        if cid in _SUPP_BY_CALL_ID:
            queried_supp_ids.add(cid)
        elif kw in _SUPP_BY_KEYWORD:
            queried_supp_ids.add(_SUPP_BY_KEYWORD[kw]["call_id"])

    missing_supplemental_queries: list[dict[str, Any]] = []
    if profile == "travel_vacuum_bags":
        missing_supplemental_queries = [
            dict(q) for q in TRAVEL_VACUUM_SUPPLEMENTAL_QUERIES if q["call_id"] not in queried_supp_ids
        ]

    return {
        "manifest": manifest,
        "primary_count": len(seen_asins),
        "missing_keepa": missing_keepa,
        "need_sif": need_sif,
        "conflict_parents": conflict_parents,
        "missing_reverse_parents": missing_reverse_parents,
        "has_variation_probe": bool(child_sales_map)
        or any(f["stage"] == "variation_probe" for f in manifest["ingested_files"]),
        "priority_detail_asins": priority_detail_asins,
        "queried_supplemental_ids": sorted(queried_supp_ids),
        "missing_supplemental_queries": missing_supplemental_queries,
        "profile": profile,
    }


def _plan_stage2_next(
    run_dir: Path,
    manifest: dict[str, Any],
    *,
    target_asins: list[str] | None = None,
    contrast_asin: str = "",
) -> dict[str, Any]:
    """Plan Stage-2 merchant-decision evidence collection after Stage 1 is complete."""
    import build_first_batch as bfb
    import merchant_decisions as md

    mp = manifest["marketplace"]
    mp_cfg = MARKETPLACE_CONFIG[mp]
    tools = {**DEFAULT_TOOLS, **(manifest.get("tools") or {})}
    stages_seen = Counter(item.get("stage", "") for item in (manifest.get("ingested_files") or []))

    # Resolve the 2 same-band/same-spec target ASINs (+ optional high-ticket contrast) from Stage 1
    ev = bfb.load_manifest_evidence(run_dir)
    stage1_res = bfb.build_first_batch(ev, top_n=int(manifest.get("target_top_n") or 100))
    stage2_loaded = md.load_stage2_inputs(run_dir, manifest)
    skus = md.resolve_target_skus(
        stage1_res["metrics"],
        stage1_res["top100_47col"],
        assumptions=stage2_loaded.get("merchant_assumptions"),
        explicit_target_asins=target_asins,
        explicit_contrast_asin=contrast_asin,
    )
    target_meta = [
        {"asin": s["asin"], "brand": s["brand"], "role": s["role"], "price_usd": s["snapshot_price_usd"], "track_name": s["track_name"]}
        for s in skus
    ]
    asin_list = [s["asin"] for s in skus]

    pending_stage2_plans: list[dict[str, Any]] = []

    if stages_seen["negative_reviews"] == 0 and asin_list:
        pending_stage2_plans.append(
            {
                "next_stage": "negative_reviews",
                "ready_to_build": False,
                "discovery_first": True,
                "requires_schema_verification": True,
                "target_skus": target_meta,
                "reason": (
                    f"Stage-2 negative_reviews missing for {len(asin_list)} target ASINs ({', '.join(asin_list)}). "
                    "Verify live parameter schema once via `aisa_get_schema` (free), quote with `aisa_quote`, run `aisa_run` "
                    "in parallel with other Stage-2 stages, persist full JSON, and ingest with "
                    "`collect_stage.py ingest --stage negative_reviews`."
                ),
                "aisa_discovery_hint": "amazon reviews list by ASIN",
                "candidate_tools": [
                    {
                        "tool": tools["amazon_reviews"],
                        "role": "amazon_reviews_list",
                        "catalog_status": "discoverable_fill_rate_unverified",
                        "target_asins": asin_list,
                        "marketplace": mp,
                        "amazon_domain": mp_cfg["amazon_domain"],
                        "verified_param_hint": {
                            "domainCode": mp_cfg["amazon_domain"].replace("amazon.", ""),
                            "star_filter_note": "Use live schema's star/rating enum (e.g. critical / one_star / two_star / three_star) and sortBy=recent or helpful; child variation reviews are auto-mapped to target ASIN at ingest.",
                        },
                    }
                ],
                "calls": [],
            }
        )

    if stages_seen["keyword_competition"] == 0:
        pending_stage2_plans.append(
            {
                "next_stage": "keyword_competition",
                "ready_to_build": False,
                "discovery_first": True,
                "requires_schema_verification": True,
                "target_skus": target_meta,
                "reason": (
                    f"Stage-2 keyword_competition (same-marketplace {mp}, explicit window, Jiimore niche / SIF / ABA / CPC & separated conversion calibers) "
                    "not yet ingested. Batch `aisa_get_schema` (free) with other Stage-2 tools, quote & run SIF + Jiimore together, "
                    "inspect returned Jiimore niche candidates, and pass `--meta-json '{\"marketplace\":...,\"window\":...,\"selected_niche_id\":...}'` on ingest."
                ),
                "aisa_discovery_hint": "amazon keyword niche jiimore SIF overview ABA CPC conversion",
                "candidate_tools": [
                    {
                        "tool": tools["sif_keyword_overview"],
                        "role": "sif_keyword_overview",
                        "catalog_status": "discoverable_fill_rate_unverified",
                        "keyword": manifest["keyword"],
                        "marketplace": mp,
                        "country": mp_cfg["sif_country"],
                    },
                    {
                        "tool": tools["jiimore_niche_info"],
                        "role": "jiimore_niche_keyword_info",
                        "catalog_status": "discoverable_fill_rate_unverified",
                        "keyword": manifest["keyword"],
                        "marketplace": mp,
                    },
                ],
                "calls": [],
            }
        )

    if stages_seen["supplier_quotes"] == 0 and asin_list:
        pending_stage2_plans.append(
            {
                "next_stage": "supplier_quotes",
                "ready_to_build": False,
                "discovery_first": True,
                "requires_schema_verification": True,
                "target_skus": target_meta,
                "reason": (
                    f"Stage-2 supplier_quotes missing for target ASINs ({', '.join(asin_list)}). "
                    "Run 1688 Chinese listing search (`listings`) in parallel with other Stage-2 stages; only fetch tier-price/MOQ detail (`l_9fe25e`) "
                    "for spec-matched offer IDs and bind with `spec_match_status: \"matched\"`, `unit_price` (or `price_tiers`), `currency`, `price_unit`, `moq`. "
                    "If no merchant_assumptions are provided and 1688 search finds no exact spec match, stop after 1 probe and build with `--report-mode full`."
                ),
                "aisa_discovery_hint": "1688 alibaba listings search and detail price tier MOQ",
                "candidate_tools": [
                    {
                        "tool": tools["alibaba_1688_listings"],
                        "role": "1688_cn_search_candidates",
                        "catalog_status": "discoverable_fill_rate_unverified",
                        "query_hint": manifest["category_label"] or manifest["keyword"],
                    },
                    {
                        "tool": tools["alibaba_1688_detail"],
                        "role": "1688_price_tiers_moq_detail",
                        "catalog_status": "discoverable_fill_rate_unverified",
                        "step": "step2_for_matched_offer_ids_only",
                    },
                ],
                "calls": [],
            }
        )

    if stages_seen["merchant_assumptions"] == 0:
        pending_stage2_plans.append(
            {
                "next_stage": "merchant_assumptions",
                "ready_to_build": False,
                "target_skus": target_meta,
                "reason": (
                    "Stage-2 merchant_assumptions not yet ingested (FX rate, freight $/kg, referral %, return/storage %, ad ACOS scenarios, target net margin %). "
                    "Ingest explicit merchant assumptions JSON via `collect_stage.py ingest --stage merchant_assumptions` or build now with `--report-mode full` "
                    "to output exact breakeven formulas and follow-up questions."
                ),
                "calls": [],
            }
        )

    social_status = _extract_social_platform_statuses(run_dir, manifest)
    pending_social = [p for p in ("reddit", "tiktok", "youtube") if social_status.get(p, "uncollected") == "uncollected"]
    if pending_social:
        pending_stage2_plans.append(
            {
                "next_stage": "social_feedback",
                "ready_to_build": False,
                "discovery_first": True,
                "requires_schema_verification": True,
                "target_skus": target_meta,
                "pending_platforms": pending_social,
                "covered_platforms": social_status,
                "reason": (
                    f"Stage-2 social_feedback missing platforms ({', '.join(pending_social)}). "
                    "Run Reddit/TikTok/YouTube discovery & collection in parallel with negative_reviews/keyword_competition, "
                    "OR ingest standardized workspace JSON (`{ok:true,calls:[{ok:true,tool,request_id,arguments,data:{platform,source_url,collection_date,status,records:[{id,text,url,record_type}]}}]}`). "
                    "Record empty (`status:'empty'`) or unavailable (`status:'unavailable'`) platforms honestly so they never repeat."
                ),
                "aisa_discovery_hint": "reddit tiktok youtube search posts comments",
                "calls": [],
            }
        )

    if pending_stage2_plans:
        primary_plan = dict(pending_stage2_plans[0])
        primary_plan["parallel_stage2_plans"] = pending_stage2_plans
        primary_plan["parallel_stage2_names"] = [p["next_stage"] for p in pending_stage2_plans]
        primary_plan["parallel_execution_hint"] = (
            "All listed `parallel_stage2_plans` (negative_reviews, keyword_competition, supplier_quotes, social_feedback) "
            "are mutually independent once Stage 1 is complete. Batch `aisa_get_schema` once across needed tools, then run them "
            "concurrently (in batched `aisa_quote`/`aisa_run` calls)."
        )
        return primary_plan

    return {
        "next_stage": "build_ready",
        "ready_to_build": True,
        "mode": "full",
        "target_skus": target_meta,
        "stage2_stages_seen": {k: stages_seen[k] for k in sorted(STAGE2_STAGES)},
        "social_platforms_status": social_status,
        "reason": "All Stage-1 and core Stage-2 merchant-decision + social_feedback stages are present (compliance_checks is optional and defaults to explicit unverified/pending-certificate status).",
        "calls": [],
    }


def plan_next(
    run_dir: Path,
    *,
    max_sif: int = 25,
    max_detail: int = 20,
    mode: str = "first-batch",
    target_asins: list[str] | None = None,
    contrast_asin: str = "",
) -> dict[str, Any]:
    state = _collect_stage_state(run_dir)
    manifest = state["manifest"]
    mp = manifest["marketplace"]
    mp_cfg = MARKETPLACE_CONFIG[mp]
    tools = manifest.get("tools") or DEFAULT_TOOLS
    pending_q = state["missing_supplemental_queries"]

    def plan_supplemental_calls() -> list[dict[str, Any]]:
        # Empty results may omit the keyword. Ingest needs the order of the calls in this plan.
        if manifest.get("pending_supplemental_queries") != pending_q:
            manifest["pending_supplemental_queries"] = pending_q
            save_manifest(run_dir, manifest)
        return build_supplemental_calls(pending_q, mp, tools=tools)

    if state["primary_count"] == 0:
        plan: dict[str, Any] = {
            "next_stage": "primary_search",
            "ready_to_build": False,
            "reason": "No primary SellerSprite search pages ingested yet.",
            "calls": build_stage1_calls(
                manifest["keyword"],
                mp,
                pages=manifest.get("primary_pages_planned", 2),
                page_size=manifest.get("page_size", 100),
                tools=tools,
            ),
        }
        if pending_q:
            plan["parallel_supplemental_calls"] = plan_supplemental_calls()
            plan["parallel_hint"] = (
                "supplemental_search does not depend on primary_search results; you may quote & run "
                "`parallel_supplemental_calls` in Wave 1 alongside `primary_search` and ingest separately as `--stage supplemental_search`."
            )
        return plan

    if state["missing_keepa"]:
        batches = _chunk(state["missing_keepa"], 100)
        calls = [
            {
                "tool": tools["keepa_product"],
                "arguments": {"asin": ",".join(batch), "domain": mp_cfg["keepa_domain"], "history": "0"},
            }
            for batch in batches
        ]
        plan = {
            "next_stage": "keepa_identity",
            "ready_to_build": False,
            "reason": f"{len(state['missing_keepa'])} primary ASINs lack Keepa parent identity projection.",
            "calls": calls,
        }
        if pending_q:
            plan["parallel_supplemental_calls"] = plan_supplemental_calls()
            plan["parallel_hint"] = (
                "supplemental_search is still pending and independent of Keepa; you may run `parallel_supplemental_calls` "
                "in parallel with `keepa_identity`."
            )
        return plan

    if state["missing_reverse_parents"] or state["need_sif"] or (state["conflict_parents"] and not state["has_variation_probe"]):
        calls: list[dict[str, Any]] = []
        sub_stages: list[str] = []
        if state["missing_reverse_parents"]:
            sub_stages.append("keepa_reverse_parents")
            for batch in _chunk(state["missing_reverse_parents"], 100):
                calls.append(
                    {
                        "tool": tools["keepa_product"],
                        "arguments": {"asin": ",".join(batch), "domain": mp_cfg["keepa_domain"], "history": "0"},
                    }
                )
        if state["need_sif"]:
            sub_stages.append("sif_identity")
            for asin in state["need_sif"][:max_sif]:
                calls.append(
                    {
                        "tool": tools["sif_asinkeywords"],
                        "arguments": {"body": {"asin": asin, "country": mp_cfg["sif_country"], "pageSize": 10}},
                    }
                )
        if state["conflict_parents"] and not state["has_variation_probe"]:
            sub_stages.append("variation_probe")
            calls.append(
                {
                    "tool": tools["sellersprite_search"],
                    "arguments": {
                        "body": {
                            "keyword": manifest["keyword"],
                            "marketplace": mp,
                            "dataSnapshotMonth": "nearly",
                            "showVariation": "Y",
                            "page": 1,
                            "size": 100,
                            "order": {"field": "total_units", "desc": "true"},
                        }
                    },
                }
            )
        return {
            "next_stage": sub_stages[0],
            "combined_stages": sub_stages,
            "ready_to_build": False,
            "reason": (
                f"Identity follow-up needed: {len(state['missing_reverse_parents'])} conflict parents reverse-check, "
                f"{len(state['need_sif'])} Keepa-null ASINs for SIF isParentAsin, "
                f"variation_probe={'needed' if (state['conflict_parents'] and not state['has_variation_probe']) else 'done'}."
            ),
            "calls": calls,
        }

    if state["priority_detail_asins"]:
        target_asins = state["priority_detail_asins"][:max_detail]
        calls = [
            {
                "tool": tools["amazon_detail"],
                "arguments": {
                    "body": {
                        "asins": ",".join(batch),
                        "amazonDomain": mp_cfg["amazon_domain"],
                    }
                },
            }
            for batch in _chunk(target_asins, 10)
        ]
        return {
            "next_stage": "detail_verification",
            "ready_to_build": False,
            "reason": (
                f"{len(target_asins)} priority TOP20 or >=$40 ASINs are currently classified as 待判定/未知 "
                "and need `aboutItemFivePoint` verification before freezing track shares."
            ),
            "priority_asins": target_asins,
            "calls": calls,
        }

    if pending_q:
        calls = plan_supplemental_calls()
        q_plan = [
            {"call_id": q["call_id"], "keyword": q["keyword"], "minPrice": q.get("minPrice")}
            for q in pending_q
        ]
        return {
            "next_stage": "supplemental_search",
            "ready_to_build": False,
            "reason": (
                f"{len(pending_q)} travel_vacuum_bags supplemental track queries not yet executed: "
                f"{', '.join(q['call_id'] for q in pending_q)} "
                "(hanging garment, digital display pump, high-ticket integrated packing cubes; "
                "successful empty results are recorded as queried and will not repeat)."
            ),
            "query_plan": q_plan,
            "calls": calls,
        }

    if mode == "full":
        return _plan_stage2_next(
            run_dir,
            manifest,
            target_asins=target_asins,
            contrast_asin=contrast_asin,
        )

    return {
        "next_stage": "build_ready",
        "ready_to_build": True,
        "reason": "All required stages (primary search, Keepa parent identity, conflict/SIF follow-up, priority detail verification, and supplemental track queries) are present.",
        "queried_supplemental_ids": state["queried_supplemental_ids"],
        "calls": [],
    }


def verify_run(run_dir: Path, *, require_keepa: bool = True, mode: str = "first-batch") -> dict[str, Any]:
    import build_first_batch as bfb  # local sibling import

    manifest = load_manifest(run_dir)
    errors: list[str] = []
    warnings: list[str] = []
    stages_seen: Counter[str] = Counter()
    queried_supp_ids: set[str] = set()

    for item in manifest.get("ingested_files") or []:
        rel = item.get("relative_path", "")
        fpath = run_dir / rel
        if not fpath.exists():
            errors.append(f"Missing ingested file: {rel}")
            continue
        actual_sha = _sha256_file(fpath)
        if item.get("sha256") and actual_sha != item["sha256"]:
            errors.append(f"SHA256 mismatch on {rel} (file was modified after ingest)")
        stages_seen[item.get("stage", "")] += 1
        if item.get("stage") == "supplemental_search":
            item_ids, _ = _extract_verified_supplemental_ids_from_item(run_dir, item)
            queried_supp_ids.update(item_ids)

    if stages_seen["primary_search"] == 0:
        errors.append("Missing required stage: primary_search")
    if require_keepa and stages_seen["keepa_identity"] == 0:
        errors.append("Missing required stage: keepa_identity (parent ASIN resolution is mandatory)")
    if stages_seen["detail_verification"] == 0:
        warnings.append("detail_verification not ingested: TOP20/high-ticket ambiguous ASINs may remain in 待判定/未知.")
    elif stages_seen["primary_search"] > 0 and stages_seen["keepa_identity"] > 0:
        try:
            st = _analyze_run_state(run_dir)
            rem_detail = st.get("priority_detail_asins") or []
            if rem_detail:
                warnings.append(
                    f"detail_verification still missing {len(rem_detail)} TOP20 / >=$40 ambiguous ASIN(s): "
                    f"{', '.join(rem_detail[:8])}. Run `collect_stage.py plan-next` to close unknown track gaps."
                )
        except Exception:
            pass

    profile = bfb.detect_category_profile(manifest.get("keyword", ""))
    if profile == "travel_vacuum_bags":
        missing_supp = [q["call_id"] for q in TRAVEL_VACUUM_SUPPLEMENTAL_QUERIES if q["call_id"] not in queried_supp_ids]
        if missing_supp:
            warnings.append(
                f"supplemental_search incomplete for travel_vacuum_bags (missing: {', '.join(missing_supp)}): "
                "run `collect_stage.py plan-next` to collect them so supplemental-candidates.csv is populated."
            )

    stage2_readiness: dict[str, bool] = {st: stages_seen[st] > 0 for st in sorted(STAGE2_STAGES)}
    social_platforms_status = _extract_social_platform_statuses(run_dir, manifest)
    if mode == "full":
        for st in ("negative_reviews", "keyword_competition", "supplier_quotes", "merchant_assumptions"):
            if stages_seen[st] == 0:
                warnings.append(
                    f"Stage-2 '{st}' not ingested: report will leave missing metrics blank and emit explicit follow-up questions/formulas."
                )
        uncol_social = [p for p in ("reddit", "tiktok", "youtube") if social_platforms_status.get(p) == "uncollected"]
        if uncol_social:
            warnings.append(
                f"Stage-2 'social_feedback' uncollected platforms ({', '.join(uncol_social)}): report will explicitly mark them as 未采集."
            )

    return {
        "ok": len(errors) == 0,
        "mode": mode,
        "run_id": manifest.get("run_id"),
        "keyword": manifest.get("keyword"),
        "marketplace": manifest.get("marketplace"),
        "collection_date": manifest.get("collection_date"),
        "stages_seen": dict(stages_seen),
        "stage2_readiness": stage2_readiness,
        "social_platforms_status": social_platforms_status,
        "queried_supplemental_ids": sorted(queried_supp_ids),
        "errors": errors,
        "warnings": warnings,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Blank-input Setall AIsa MCP collection orchestrator.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_init = sub.add_parser("init", help="Initialize a fresh run directory and emit Stage-1 AIsa calls.")
    p_init.add_argument("--run-dir", required=True, type=Path)
    p_init.add_argument("--keyword", required=True)
    p_init.add_argument("--marketplace", default="US")
    p_init.add_argument("--collection-date", default="")
    p_init.add_argument("--category-label", default="")
    p_init.add_argument("--pages", type=int, default=2)
    p_init.add_argument("--page-size", type=int, default=100)
    p_init.add_argument("--top-n", type=int, default=100)
    p_init.add_argument("--force", action="store_true")

    p_ing = sub.add_parser("ingest", help="Validate and copy a real Setall aisa_run or workspace Stage-2 JSON into raw/.")
    p_ing.add_argument("--run-dir", required=True, type=Path)
    p_ing.add_argument("--stage", required=True, choices=sorted(VALID_STAGES))
    p_ing.add_argument("--source", required=True, type=Path)
    p_ing.add_argument("--label", default="")
    p_ing.add_argument("--meta-json", default="")
    p_ing.add_argument("--allow-keyword-mismatch", action="store_true")

    p_plan = sub.add_parser("plan-next", help="Compute exact next-stage AIsa MCP call payloads from ingested raw/.")
    p_plan.add_argument("--run-dir", required=True, type=Path)
    p_plan.add_argument("--max-sif", type=int, default=25)
    p_plan.add_argument("--max-detail", type=int, default=20)
    p_plan.add_argument("--mode", choices=("first-batch", "full"), default="first-batch")
    p_plan.add_argument("--target-asins", default="", help="Optional comma-separated 2 target benchmark ASINs for Stage 2.")
    p_plan.add_argument("--contrast-asin", default="", help="Optional high-price contrast ASIN for Stage 2.")

    p_ver = sub.add_parser("verify", help="Verify manifest integrity and required stages before building.")
    p_ver.add_argument("--run-dir", required=True, type=Path)
    p_ver.add_argument("--no-require-keepa", action="store_true")
    p_ver.add_argument("--mode", choices=("first-batch", "full"), default="first-batch")

    args = parser.parse_args()
    if args.cmd == "init":
        out = init_run(
            args.run_dir,
            keyword=args.keyword,
            marketplace=args.marketplace,
            collection_date=args.collection_date,
            category_label=args.category_label,
            pages=args.pages,
            page_size=args.page_size,
            top_n=args.top_n,
            force=args.force,
        )
    elif args.cmd == "ingest":
        out = ingest_stage(
            args.run_dir,
            stage=args.stage,
            source_path=args.source,
            label=args.label,
            meta_json=args.meta_json,
            allow_keyword_mismatch=args.allow_keyword_mismatch,
        )
    elif args.cmd == "plan-next":
        t_asins = [a.strip() for a in args.target_asins.split(",") if a.strip()] if args.target_asins else None
        out = plan_next(
            args.run_dir,
            max_sif=args.max_sif,
            max_detail=args.max_detail,
            mode=args.mode,
            target_asins=t_asins,
            contrast_asin=args.contrast_asin,
        )
    elif args.cmd == "verify":
        out = verify_run(args.run_dir, require_keepa=not args.no_require_keepa, mode=args.mode)
        print(json.dumps(out, ensure_ascii=False, indent=2))
        return 0 if out["ok"] else 2
    else:
        raise ValueError(f"Unknown command: {args.cmd}")

    print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
