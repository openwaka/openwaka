#!/usr/bin/env python3
"""Merge saved creator searches, email lookups, profiles and video audits offline.

Preview with --exclude-file. Use --state-file once for the combined final pass
of each round. The digest is bounded independently of the saved results.
"""
import argparse
import json
import math
import re
import unicodedata
from datetime import date, datetime, timezone
from pathlib import Path
from statistics import mean
from tempfile import TemporaryDirectory
from urllib.parse import unquote, urlsplit

PLATFORMS = ("youtube", "instagram", "tiktok")
EMAIL_LABELS = {
    "bio_email": "Verified in creator database (bio_email)",
    "across_platform": "Found in creator database (across_platform, unverified)",
    "valid": "Verified in creator database (valid)",
}
EXTERNAL_VERIFICATION = "Independently verified on external site"
DAYS = {
    unit: scale
    for scale, names in (
        (1 / 24, "h hour hours hora horas stunde stunden 小时"),
        (1, "d day days dia dias tag tage tagen 天"),
        (7, "w week weeks semana semanas woche wochen 周"),
        (30, "mo month months mes meses monat monate monaten 个月"),
        (365, "y year years ano anos jahr jahre jahren 年"),
    )
    for unit in names.split()
}


def parse_published_age_days(raw: str | None, reference_date: date | None = None) -> float | None:
    """Use calendar days for ISO dates and approximate relative months/years as 30/365 days."""
    if not raw:
        return None
    text = raw.strip()
    try:
        published = datetime.fromisoformat(text.replace("Z", "+00:00")).date()
        return float(((reference_date or date.today()) - published).days)
    except ValueError:
        pass

    text = "".join(c for c in unicodedata.normalize("NFD", text.lower()) if not unicodedata.combining(c))
    text = re.sub(r"^(?:streamed|premiered|transmitido|estreou)\s+", "", text)
    if text in ("today", "hoje", "hoy", "heute", "今天"):
        return 0.0
    if text in ("yesterday", "ontem", "ayer", "gestern", "昨天"):
        return 1.0
    match = re.fullmatch(r"(?:(ha|hace|vor)\s+)?(\d+)\s*([a-z]+|小时|天|周|个月|年)(?:\s*(ago|前))?", text)
    if not match:
        return None
    prefix, count, unit, suffix = match.groups()
    if not (prefix or suffix) or (prefix and suffix) or unit not in DAYS:
        return None
    return float(count) * DAYS[unit]


def field(row, *names):
    """Keep scalar zeroes. Never pass provider objects through as spreadsheet cells."""
    for name in names:
        value = row.get(name)
        if type(value) in (str, int, float) and str(value).strip():
            return str(value).strip()
    return ""


def number(row, *names):
    value = field(row, *names).lower().replace(",", "")
    match = re.fullmatch(r"(\d+(?:\.\d+)?)\s*([kmb]?)\s*(?:views)?", value)
    if match:
        n = float(match[1]) * {"": 1, "k": 1000, "m": 1000000, "b": 1000000000}[match[2]]
        if math.isfinite(n):
            return int(n) if n.is_integer() else n
    return None


def profile_parts(value):
    """Extract platform, channel ID and handle without changing case in outbound URLs."""
    if not value:
        return "", "", ""
    try:
        url = urlsplit(value if "://" in value or value.startswith("/") else "//" + value)
    except ValueError:
        return "", "", ""
    host = url.hostname or ""
    platform = next((p for p in PLATFORMS if host == p + ".com" or host.endswith("." + p + ".com")), "")
    parts = unquote(url.path).strip("/").split("/")
    if platform == "youtube" or not host:
        if parts[0].lower() == "channel" and len(parts) > 1:
            return "youtube", parts[1], ""
        if parts[0].startswith("@"):
            return platform, "", parts[0][1:]
    if platform in ("instagram", "tiktok"):
        return platform, "", parts[0].lstrip("@")
    return platform, "", ""


def canonical_creator_keys(platform, channel_id, handle, profile_url) -> list[str]:
    url_platform, url_id, url_handle = profile_parts(profile_url)
    platform = (url_platform or platform or "").lower()
    handle = (handle or "").strip()
    if "://" in handle or handle.startswith("/"):
        handle_platform, handle_id, handle = profile_parts(handle)
        platform = handle_platform or platform
        channel_id = channel_id or handle_id
    handle = re.split(r"[/#?]", handle.lstrip("@"))[0]
    keys = []
    for kind, value in (("id", channel_id), ("id", url_id), ("handle", handle), ("handle", url_handle)):
        if platform and value:
            key = f"{platform}:{kind}:{str(value).strip().lower()}"
            if key not in keys:
                keys.append(key)
    return keys


def records(data, tool="", platform=""):
    """Unwrap saved calls, MCP results and plain response containers."""
    if isinstance(data, list):
        for item in data:
            yield from records(item, tool, platform)
    elif isinstance(data, dict):
        if data.get("ok") is False or data.get("successful") is False:
            return
        tool = field(data, "tool") or tool
        platform = field(data, "platform").lower() or platform
        if tool.startswith("crawl4ai.youtube-"):
            platform = "youtube"
        if tool == "crawl4ai.youtube-channel-videos" and "items" in data and any(
            name in data for name in ("channel", "channel_id", "channel_url", "handle")
        ):
            yield {**data, "videos": data["items"]}, tool, platform
            return
        for key in ("calls", "results", "data", "result", "items", "creators", "profiles", "channels"):
            if isinstance(data.get(key), (dict, list)):
                yield from records(data[key], tool, platform)
                return
        for name in ([platform] if platform in PLATFORMS else PLATFORMS):
            if isinstance(data.get(name), dict):
                yield {**data, **data[name]}, tool, name
                return
        yield data, tool, platform


def normalize(row, tool, platform, reference):
    channel = row.get("channel")
    videos = row.get("videos") or []
    # Flat video lists have their own IDs and watch URLs. Only the channel
    # identifies a creator, even when the caller sets --platform.
    if not videos and ("video_id" in row or ("views" in row and any(k.startswith("channel") for k in row))):
        videos = [row]
        row = {k: v for k, v in row.items() if k.startswith("channel") or k in ("handle", "username")}
    if isinstance(channel, dict):
        row = {**row, **channel}
    url = field(row, "profileUrl", "profile_url", "channel_url", "channelUrl", "link", "url")
    handle = field(row, "username", "handle", "custom_url", "channel_handle", "channelHandle", "unique_id")
    channel_id = field(row, "channel_id", "channelId", "user_id", "id")
    if isinstance(channel, str) and channel.startswith(("@", "https://")):
        handle = handle or channel
    if isinstance(channel, str) and channel.startswith("UC"):
        channel_id = channel_id or channel
    if "://" in handle:
        url, handle = handle, ""
    inferred, url_id, url_handle = profile_parts(url)
    platform = inferred or platform or ("youtube" if channel_id.lower().startswith("uc") else "")
    channel_id = channel_id or url_id
    handle = re.split(r"[/#?]", handle.strip("/").lstrip("@"))[0] or url_handle
    keys = canonical_creator_keys(platform, channel_id, handle, url)
    if not keys:
        return None
    if not url and platform == "youtube" and channel_id:
        url = "https://www.youtube.com/channel/" + channel_id
    elif not url and handle and platform in PLATFORMS:
        url = f"https://www.{platform}.com/" + ("" if platform == "instagram" else "@") + handle

    email = row.get("email")
    if isinstance(email, dict):
        address, status, source = field(email, "value"), field(email, "status"), field(email, "source")
    else:
        address, status, source = field(row, "email"), field(row, "email_status"), field(row, "email_source")

    published = field(row, "most_recent_post_date", "latest_post_date", "published_time", "published_at", "published")
    age = parse_published_age_days(published, reference)
    views = []
    for video in videos:
        if not isinstance(video, dict):
            continue
        count = number(video, "views", "view_count", "viewCount")
        if count is not None:
            views.append(count)
        raw = field(video, "published_time", "publishedTime", "published_at", "publishedAt", "published",
                    "publishedTimeText", "published_date", "date")
        days = parse_published_age_days(raw, reference)
        if days is not None and days >= 0 and (age is None or age < 0 or days < age):
            age, published = days, raw

    return {
        "keys": keys, "platform": platform, "channel_id": channel_id, "handle": handle.lower(),
        "profile_url": re.split(r"[?#]", url)[0].rstrip("/"),
        "display_name": field(row, "fullName", "full_name", "display_name", "title", "name"),
        "bio": field(row, "biography", "description", "bio"),
        "region": field(row, "region", "country"), "language": field(row, "language", "language_code"),
        "followers": number(row, "followerCount", "subscriber_count", "followers", "followers_count", "subscribers"),
        "avg_views": number(row, "averagePlayCount", "avg_views", "average_views"),
        "median_views": number(row, "medianPlayCount", "median_views"),
        "engagement_rate": number(row, "averageEngagementRate", "engagement_rate"),
        "engagement_percent": number(row, "engagement_percent"),
        "face_visibility": field(row, "faceVisibility", "face_visibility"),
        "email": address, "email_status": status, "email_source": source, "email_type": field(row, "email_type"),
        "latest_post_date": published, "latest_post_age_days": age,
        "source": tool, "video_views": views,
    }


def group_profiles(rows):
    """A later search hit can bridge an ID-only lookup and a handle-only profile."""
    groups, owner = {}, {}
    for index, row in enumerate(rows):
        matches = sorted({owner[key] for key in row["keys"] if key in owner})
        target = matches[0] if matches else index
        group = groups.setdefault(target, [])
        for other in matches[1:]:
            for previous in groups.pop(other):
                group.append(previous)
                for key in previous["keys"]:
                    owner[key] = target
        group.append(row)
        for key in row["keys"]:
            owner[key] = target
    return groups.values()


def evidence(row):
    status, source = row["email_status"].lower(), row["email_source"].lower()
    if row["email"]:
        if status in ("found", "valid") and source == "across_platform":
            return source
        if status == "found" and source == "bio_email":
            return source
        if status == "valid":
            return "valid"
    return ""


def merge(group, collected):
    row = group[0].copy()
    for item in group[1:]:
        for key, value in item.items():
            if row[key] in ("", None):
                row[key] = value
    row["keys"] = sorted({key for item in group for key in item["keys"]})
    row["source"] = ", ".join(dict.fromkeys(item["source"] for item in group if item["source"]))
    row["collected"] = collected.isoformat()

    # Keep the address and its evidence together, even when providers disagree.
    def contact_rank(item):
        level = evidence(item)
        return (
            level in ("bio_email", "valid"),
            level == "bio_email",
            level == "across_platform",
            bool(item["email"]),
            bool(item["email_status"]),
        )

    contact = max(group, key=contact_rank)
    for key in ("email", "email_source", "email_status", "email_type"):
        row[key] = contact[key]
    missing = not row["email"] and row["email_status"].lower() in ("not_found", "missing")
    row["email_verification"] = EMAIL_LABELS.get(evidence(contact), "Not public" if missing else "Unverified")

    views = [count for item in group for count in item["video_views"]]
    del row["video_views"]
    if views:
        row["avg_views"] = mean(views)
    dated = [item for item in group if item["latest_post_age_days"] is not None and item["latest_post_age_days"] >= 0]
    latest = min(dated, key=lambda item: item["latest_post_age_days"]) if dated else {}
    row["latest_post_age_days"] = latest.get("latest_post_age_days")
    row["latest_post_date"] = latest.get("latest_post_date", "")
    return row


def seen_keys(data, platform):
    if isinstance(data, list):
        for entry in data:
            yield from seen_keys(entry, platform)
    elif isinstance(data, dict):
        for name in ("keys", "seen", "creators", "handles", "ids", "urls"):
            if name in data:
                yield from seen_keys(data[name], platform)
        yield from canonical_creator_keys(field(data, "platform") or platform, field(data, "channel_id", "id"),
                                          field(data, "handle", "username"), field(data, "profile_url", "profileUrl", "url"))
    elif isinstance(data, (str, int)):
        value = str(data).strip()
        if re.fullmatch(r"[^:]+:(?:id|handle):.+", value, re.I):
            yield value.lower()
        elif "://" in value or value.startswith("/") or ".com/" in value:
            yield from canonical_creator_keys(platform, "", "", value)
        else:
            for name in (platform,) if platform else PLATFORMS:
                yield from canonical_creator_keys(name, "" if value.startswith("@") else value, value, "")


def passes(row, args):
    if args.platform and args.platform != row["platform"]:
        return False
    if args.require_email and not row["email"]:
        return False
    for name, low, high in (("followers", args.min_followers, args.max_followers),
                            ("avg_views", args.min_avg_views, None),
                            ("latest_post_age_days", None, args.max_age_days)):
        value = row[name]
        if low is not None and (value is None or value < low):
            return False
        if high is not None and (value is None or value > high):
            return False
    return True


def xlsx_spec(creators):
    headers = ["Platform", "Handle", "Display Name", "Profile URL", "Region", "Content Language",
               "Followers", "Avg Views", "Latest Post", "Age (days)", "Public Email", "Email Verification Level",
               "Source", "Collection Date", "Stage", "Priority Tier", "Language Match", "Fit Reason",
               "Red Flags / Notes", "Outreach Status"]
    rows = []
    for row in creators:
        rows.append([row["platform"], row["handle"], row["display_name"], row["profile_url"], row["region"],
                     row["language"], row["followers"], row["avg_views"], row["latest_post_date"],
                     row["latest_post_age_days"], row["email"] if evidence(row) else "", row["email_verification"],
                     row["source"], row["collected"], "Discovery Candidates (Unvetted)", "", "", "", "", "Pending"])
    end = max(2, len(rows) + 1)
    verified = "+".join(
        f'COUNTIFS(Shortlist!K2:K{end},"<>",Shortlist!L2:L{end},"{label}")'
        for label in (EMAIL_LABELS["bio_email"], EMAIL_LABELS["valid"], EXTERNAL_VERIFICATION)
    )
    summary = [["Creators", {"formula": f"=COUNTA(Shortlist!A2:A{end})"}],
               ["Verified emails", {"formula": "=" + verified}]]
    for column, labels in (
        ("O", ["Discovery Candidates (Unvetted)", "Vetted Shortlist"]),
        ("P", ["High", "Medium", "Watch", "Exclude"]),
        ("Q", ["Match", "Mismatch"]),
        ("L", [*EMAIL_LABELS.values(), EXTERNAL_VERIFICATION, "Not public", "Unverified"]),
    ):
        for label in labels:
            summary.append([label, {"formula": f'=COUNTIF(Shortlist!{column}2:{column}{end},"{label}")'}])
    return {"sheets": [{"name": "Shortlist", "headers": headers, "rows": rows},
                       {"name": "Summary", "headers": ["Metric", "Count"], "rows": summary}]}


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False) + "\n", encoding="utf-8")


def parse(args):
    reference = args.reference_date or args.collected
    rows = []
    for path in args.files:
        for raw, tool, platform in records(read_json(path)):
            row = normalize(raw, tool, platform or args.platform, reference)
            if row:
                rows.append(row)
    groups = group_profiles(rows)
    excluded = set(seen_keys(read_json(args.exclude_file), args.platform)) if args.exclude_file else set()
    seen = set()
    if args.state_file and args.state_file.exists():
        seen.update(seen_keys(read_json(args.state_file), args.platform))
    kept = []
    skipped = filtered = 0
    for group in groups:
        row = merge(group, args.collected)
        keys = row["keys"]
        if seen.intersection(keys):
            seen.update(keys)  # Remember new aliases even on a repeat.
            skipped += 1
        elif excluded.intersection(keys):
            skipped += 1
        elif not passes(row, args):
            filtered += 1
        else:
            kept.append(row)
            seen.update(keys)

    summary = {"input": len(rows), "merged": len(groups), "skipped_seen": skipped, "filtered_out": filtered,
               "kept": len(kept), "with_email": sum(bool(row["email"]) for row in kept)}
    if args.out:
        write_json(args.out, {"summary": summary, "creators": kept, "skipped_seen": skipped, "filtered_out": filtered})
    if args.xlsx_spec:
        write_json(args.xlsx_spec, xlsx_spec(kept))
    if args.state_file:
        args.state_file.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=args.state_file.parent) as directory:
            temp = Path(directory) / "keys.json"
            write_json(temp, sorted(seen))
            temp.replace(args.state_file)

    digest = " ".join(f"{name}={n}" for name, n in summary.items()) + "\n"
    for row in kept[:args.limit]:
        name = "@" + row["handle"] if row["handle"] else row["channel_id"]
        line = (f"{row['platform']} {name} followers={row['followers']} views={row['avg_views']} "
                f"days={row['latest_post_age_days']} email={row['email_verification']}")
        line = " ".join(line.split())[:140] + "\n"
        if len((digest + line).encode()) > 2000:
            break
        digest += line
    print(digest, end="")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    cmd = parser.add_subparsers(required=True).add_parser("parse")
    cmd.add_argument("files", type=Path, nargs="+")
    cmd.add_argument("--platform", choices=PLATFORMS)
    cmd.add_argument("--min-followers", type=int)
    cmd.add_argument("--max-followers", type=int)
    cmd.add_argument("--min-avg-views", type=float)
    cmd.add_argument("--max-age-days", type=float)
    cmd.add_argument("--require-email", action="store_true")
    cmd.add_argument("--exclude-file", type=Path, help="Read-only JSON list of keys, handles, IDs or URLs")
    cmd.add_argument("--state-file", type=Path, help="Skip known profiles and save kept keys across rounds")
    cmd.add_argument("--collected", type=date.fromisoformat, default=datetime.now(timezone.utc).date())
    cmd.add_argument("--reference-date", type=date.fromisoformat)
    cmd.add_argument("--limit", type=int, default=30, help="Maximum digest rows, independent of saved results")
    cmd.add_argument("-o", dest="out", type=Path)
    cmd.add_argument("--xlsx-spec", type=Path)
    args = parser.parse_args()
    outputs = [p.resolve() for p in (args.out, args.xlsx_spec, args.state_file) if p]
    if len(set(outputs)) != len(outputs) or any(p and p.resolve() in outputs for p in [*args.files, args.exclude_file]):
        cmd.error("Use separate paths for inputs, exclusions, state and outputs")
    if args.limit < 0:
        cmd.error("--limit must be nonnegative")
    try:
        parse(args)
    except (OSError, ValueError) as error:
        cmd.error(str(error))


if __name__ == "__main__":
    main()
