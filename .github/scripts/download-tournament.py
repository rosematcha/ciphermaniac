#!/usr/bin/env python3
"""
Tournament downloader for GitHub Actions.

Labs-first implementation that ingests Masters division data from
labs.limitlesstcg.com / mew.limitlesstcg.com endpoints and uploads reports to R2.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import requests
from bs4 import BeautifulSoup

# Shared R2 helpers (retrying client + typed read results). lib/r2.py has an
# underscore-free name so it imports cleanly regardless of the current directory,
# including when this module is loaded via importlib by sibling scripts.
sys.path.insert(0, str(Path(__file__).resolve().parent / "lib"))
import r2  # noqa: E402
from labs_source import build_labs_source_event, merge_supplemental_decks, supplemental_decks  # noqa: E402


LIMITLESS_BASE_URL = "https://limitlesstcg.com"
LIMITLESS_LABS_BASE_URL = "https://labs.limitlesstcg.com"
LIMITLESS_MEW_BASE_URL = "https://mew.limitlesstcg.com/labs/data/tcg"
DIVISION = "MA"

LOCAL_EXPORT_DIR = os.environ.get("LOCAL_EXPORT_DIR")
CARD_TYPES_KEY = "assets/data/card-types.json"
LOCAL_CARD_TYPES_PATH = Path("public") / "assets" / "data" / "card-types.json"
AUTO_THUMB_MAX = 2
AUTO_THUMB_REQUIRED_PCT = 30
ARCHETYPE_DESCRIPTOR_TOKENS = {"box", "control", "festival", "lead", "toolbox", "turbo"}

FETCH_CONCURRENCY = int(os.environ.get("LABS_FETCH_CONCURRENCY", "20"))
HTTP_TIMEOUT = int(os.environ.get("LABS_HTTP_TIMEOUT", "20"))
HTTP_RETRIES = int(os.environ.get("LABS_HTTP_RETRIES", "4"))

# Placement-based success tags
PLACEMENT_TAG_RULES = [
    {"tag": "winner", "maxPlacing": 1, "minPlayers": 2},
    {"tag": "top2", "maxPlacing": 2, "minPlayers": 4},
    {"tag": "top4", "maxPlacing": 4, "minPlayers": 8},
    {"tag": "top8", "maxPlacing": 8, "minPlayers": 16},
    {"tag": "top16", "maxPlacing": 16, "minPlayers": 32},
]
PERCENT_TAG_RULES = [
    {"tag": "top10", "fraction": 0.1, "minPlayers": 20},
    {"tag": "top25", "fraction": 0.25, "minPlayers": 12},
    {"tag": "top50", "fraction": 0.5, "minPlayers": 8},
]

REPORT_VERSION = "3.1"

# Month mapping for date parsing
_MONTHS = {
    "january": 1,
    "february": 2,
    "march": 3,
    "april": 4,
    "may": 5,
    "june": 6,
    "july": 7,
    "august": 8,
    "september": 9,
    "october": 10,
    "november": 11,
    "december": 12,
}
_START_DATE_RE = re.compile(
    r"^([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?"
    r"(?:\s*[\-–]\s*(?:(?:[A-Za-z]+)\s+)?\d{1,2}(?:st|nd|rd|th)?)?,\s*(\d{4})$"
)


def compose_category_path(category, trainer_type=None, energy_type=None, ace_spec=False):
    base = (category or "").lower()
    if not base:
        return ""
    parts = [base]
    if base == "trainer":
        if trainer_type:
            parts.append(trainer_type.lower())
        # Appended to the card's real subtype (trainer/item/acespec), matching
        # compose_category_path in scrape-memorial.py and composeCategoryPath in
        # shared/reportUtils.ts.
        if ace_spec:
            parts.append("acespec")
    elif base == "energy" and energy_type:
        parts.append(energy_type.lower())
    return "/".join(parts)


def parse_bool_env(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    normalized = str(raw).strip().lower()
    if normalized in {"1", "true", "yes", "y", "on"}:
        return True
    if normalized in {"0", "false", "no", "n", "off"}:
        return False
    return default


def sanitize_for_path(text):
    return re.sub(r'[<>:"/\\|?*]', "", text)


def normalize_card_number(value: Any) -> Optional[str]:
    if value is None:
        return None
    raw = str(value).strip()
    if not raw:
        return None
    match = re.match(r"^(\d+)([A-Za-z]*)$", raw)
    if not match:
        return raw.upper()
    digits, suffix = match.groups()
    return f"{digits.zfill(3)}{suffix.upper()}"


def repair_text(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    text = str(value)
    # Attempt to repair common mojibake cases for UTF-8 text decoded as latin-1.
    if "â" in text or "Ã" in text:
        try:
            repaired = text.encode("latin1").decode("utf-8")
            if repaired:
                text = repaired
        except Exception:
            pass
    return text.strip()


def build_number_variants(number):
    if number is None:
        return []
    raw = str(number).strip()
    if not raw:
        return []
    normalized = raw.upper()
    match = re.match(r"^0*(\d+)([A-Z]*)$", normalized)
    if not match:
        return [normalized]
    digits, suffix = match.groups()
    trimmed_digits = digits.lstrip("0") or "0"
    primary = f"{trimmed_digits}{suffix}"
    variants = [primary]
    padded = f"{digits}{suffix}"
    if primary != padded:
        variants.append(padded)
    return variants


def load_card_types_database(r2_client, bucket_name):
    if LOCAL_CARD_TYPES_PATH.is_file():
        try:
            data = json.loads(LOCAL_CARD_TYPES_PATH.read_text(encoding="utf-8"))
            print(f"Loaded card types database from {LOCAL_CARD_TYPES_PATH}")
            return data
        except json.JSONDecodeError:
            print(f"Warning: Failed to parse {LOCAL_CARD_TYPES_PATH}")
    if not r2_client:
        print("Card types database unavailable (no R2 client)")
        return {}
    result = r2.read_json(r2_client, bucket_name, CARD_TYPES_KEY)
    if result.status == "missing":
        print("Card types database not found in R2; continuing without enrichment")
        return {}
    if result.status != "found":
        # A transport blip or corrupt payload must abort, not silently degrade
        # canonicalization by returning an empty database.
        raise result.error
    data = result.value
    print(f"Loaded card types database from R2 ({len(data)} entries)")
    return data


def enrich_card_entry(card, card_types_db):
    enriched = dict(card)
    set_code = enriched.get("set")
    number = enriched.get("number")
    key = f"{set_code}::{number}" if set_code and number else None
    info = card_types_db.get(key) if key else None

    if info:
        card_type = info.get("cardType")
        if card_type:
            enriched["category"] = card_type
        if card_type == "trainer" and info.get("subType"):
            enriched["trainerType"] = info["subType"]
        if card_type == "energy" and info.get("subType"):
            enriched["energyType"] = info["subType"]
        if card_type == "pokemon" and info.get("evolutionInfo"):
            enriched["evolutionInfo"] = info["evolutionInfo"]
        if info.get("fullType"):
            enriched["fullType"] = info["fullType"]
        # No card-type gate: special-energy ACE SPECs are flagged too.
        if info.get("aceSpec"):
            enriched["aceSpec"] = True

    return enriched


def anonymize_name(name: str, anonymize: bool) -> str:
    if not anonymize or not name:
        return name
    digest = hashlib.sha1(name.encode("utf-8")).hexdigest()[:10]
    return f"Player-{digest}"


def request_with_retries(session, method, url, retries=HTTP_RETRIES, backoff_factor=0.5, **kwargs):
    import time

    last_exc = None
    for attempt in range(1, retries + 1):
        try:
            resp = session.request(method, url, **kwargs)
            resp.raise_for_status()
            return resp
        except requests.exceptions.RequestException as e:
            last_exc = e
            sleep_for = backoff_factor * (2 ** (attempt - 1))
            print(f"Request failed (attempt {attempt}/{retries}): {e}; retrying in {sleep_for}s...")
            time.sleep(sleep_for)
    print(f"All retries failed for {url}: {last_exc}")
    return None


def fetch_json_with_retries(session: requests.Session, url: str, timeout: int = HTTP_TIMEOUT) -> Any:
    headers = {"User-Agent": "Mozilla/5.0", "Accept": "application/json"}
    resp = request_with_retries(session, "GET", url, headers=headers, timeout=timeout)
    if not resp:
        return None
    try:
        return resp.json()
    except Exception:
        return None


def get_soup(url: str, session: requests.Session):
    headers = {"User-Agent": "Mozilla/5.0"}
    resp = request_with_retries(session, "GET", url, headers=headers, timeout=HTTP_TIMEOUT)
    if not resp:
        return None, None
    resp.encoding = "utf-8"
    return BeautifulSoup(resp.text, "html.parser"), resp.text


def parse_start_date(text: str):
    if not text:
        return None, None
    t = text.strip()
    iso = extract_start_date_from_text(t)
    return iso, t


def extract_start_date_from_text(text: Optional[str]) -> Optional[str]:
    if not text:
        return None
    t = text.strip()
    # Accept:
    # - same-month ranges: February 13-15, 2026
    # - cross-month ranges: February 27-March 1, 2026
    m = _START_DATE_RE.search(t)
    if not m:
        return None
    month_name = m.group(1).lower()
    day = int(m.group(2))
    year = int(m.group(3))
    month = _MONTHS.get(month_name)
    if not month:
        return None
    try:
        return datetime(year, month, day, tzinfo=timezone.utc).date().isoformat()
    except Exception:
        return None


def resolve_reference_to_labs_code(input_value: str, session: requests.Session) -> Tuple[str, str, Optional[str]]:
    """
    Resolve any supported input into a labs code.

    Returns (labs_code_4_digits, source_url, limitless_tournament_url_or_none)
    """
    raw = (input_value or "").strip()
    if not raw:
        raise ValueError("Empty tournament input")

    # labs URL variants
    labs_match = re.search(r"labs\.limitlesstcg\.com/(\d{4})", raw)
    if labs_match:
        code = labs_match.group(1)
        return code, f"{LIMITLESS_LABS_BASE_URL}/{code}/standings", None

    # explicit labs code
    if re.fullmatch(r"\d{4}", raw):
        return raw, f"{LIMITLESS_LABS_BASE_URL}/{raw}/standings", None

    # Limitless tournament URL or ID
    limitlesstcg_id = None
    m = re.search(r"limitlesstcg\.com/tournaments/(\d+)", raw)
    if m:
        limitlesstcg_id = m.group(1)
    elif re.fullmatch(r"\d+", raw):
        # numeric input: first treat as limitless tournament id for compatibility.
        limitlesstcg_id = raw

    if limitlesstcg_id:
        tournament_url = f"{LIMITLESS_BASE_URL}/tournaments/{limitlesstcg_id}"
        soup, html_text = get_soup(tournament_url, session)
        if not soup and not html_text:
            raise RuntimeError(f"Failed to load {tournament_url}")

        text = html_text or ""
        link_match = re.search(r"https://labs\.limitlesstcg\.com/(\d{4})/standings", text)
        if link_match:
            code = link_match.group(1)
            return code, f"{LIMITLESS_LABS_BASE_URL}/{code}/standings", tournament_url

        raise ValueError(
            "Could not map Limitless tournament to Labs. Provide a Labs URL/code directly "
            "(e.g. https://labs.limitlesstcg.com/0054/standings or 0054)."
        )

    raise ValueError(
        "Unsupported tournament input. Provide Labs URL/code or Limitless tournament URL/ID "
        "(e.g. 0054, https://labs.limitlesstcg.com/0054/standings, "
        "https://limitlesstcg.com/tournaments/517, 517)."
    )


def fetch_labs_page_metadata(code: str, session: requests.Session) -> Dict[str, Any]:
    url = f"{LIMITLESS_LABS_BASE_URL}/{code}/standings"
    soup, _ = get_soup(url, session)
    if not soup:
        return {}

    title = soup.find("title")
    og_title = soup.find("meta", attrs={"property": "og:title"})
    tournament_name = None
    if og_title and og_title.get("content"):
        tournament_name = og_title.get("content")
    elif title and title.text:
        tournament_name = title.text
    tournament_name = repair_text(tournament_name)
    if tournament_name:
        tournament_name = re.sub(r"\s+[–-]\s+Limitless Labs$", "", tournament_name, flags=re.IGNORECASE).strip()

    date_text = None
    players = None
    country = None

    # Header line has "Month Day–Day, Year • N players"
    for div in soup.find_all("div"):
        txt = div.get_text(" ", strip=True)
        if " players" in txt and re.search(r"\d{4}", txt):
            parts = [p.strip() for p in txt.split("•") if p.strip()]
            if parts:
                date_text = repair_text(parts[0])
            for part in parts:
                m = re.search(r"(\d+)\s+players", part, re.IGNORECASE)
                if m:
                    try:
                        players = int(m.group(1))
                    except Exception:
                        players = None
            break

    # Country from flag image title/alt near header if available.
    flag = soup.find("img", attrs={"title": True})
    if flag and flag.get("title") and len(flag.get("title")) <= 3:
        country = flag.get("title")

    return {
        "name": tournament_name,
        "dateText": repair_text(date_text),
        "players": players,
        "country": country,
        "sourceUrl": url,
    }


def fetch_labs_tournament(session: requests.Session, tournament_id: int) -> Dict[str, Any]:
    url = f"{LIMITLESS_MEW_BASE_URL}/tournament?id={tournament_id}&division={DIVISION}"
    payload = fetch_json_with_retries(session, url)
    if not payload or not payload.get("ok"):
        raise RuntimeError(f"Failed to fetch tournament metadata from {url}")
    message = payload.get("message")
    if not isinstance(message, dict):
        raise RuntimeError("Invalid tournament metadata payload")
    return message


def fetch_labs_standings(session: requests.Session, tournament_id: int) -> List[Dict[str, Any]]:
    url = f"{LIMITLESS_MEW_BASE_URL}/standings?tournamentId={tournament_id}&division={DIVISION}"
    payload = fetch_json_with_retries(session, url)
    if not payload or not payload.get("ok"):
        raise RuntimeError(f"Failed to fetch standings from {url}")
    message = payload.get("message")
    if not isinstance(message, list):
        raise RuntimeError("Invalid standings payload")
    return message


def fetch_player_decklist(session: requests.Session, tournament_id: int, tp_id: int) -> Optional[Dict[str, Any]]:
    url = f"{LIMITLESS_MEW_BASE_URL}/decklist?tournamentId={tournament_id}&playerId={tp_id}"
    payload = fetch_json_with_retries(session, url)
    if not payload or payload.get("ok") is not True:
        return None
    return payload.get("message")


def fetch_player_matches(session: requests.Session, tournament_id: int, tp_id: int) -> List[Dict[str, Any]]:
    url = f"{LIMITLESS_MEW_BASE_URL}/matches?tournamentId={tournament_id}&playerId={tp_id}"
    payload = fetch_json_with_retries(session, url)
    if not payload or payload.get("ok") is not True:
        return []
    message = payload.get("message")
    if not isinstance(message, list):
        return []
    return message


def canonicalize_variant(set_code: str, number: str):
    sc = (set_code or "").upper().strip()
    num = (number or "").lstrip("0")
    num = num.zfill(3) if num else num
    return sc, num


def generate_report_json(deck_list, deck_total, _all_decks_for_variants):
    card_data = defaultdict(list)
    name_casing = {}
    uid_meta = {}
    uid_category = {}

    for deck in deck_list:
        per_deck_counts = defaultdict(int)
        per_deck_seen_meta = {}

        for card in deck.get("cards", []):
            name = card.get("name", "")
            set_code = card.get("set", "")
            number = card.get("number", "")
            sc, num = canonicalize_variant(set_code, number)
            count = int(card.get("count", 0))
            if count <= 0:
                continue

            uid = f"{name}::{sc}::{num}" if sc and num else name
            per_deck_counts[uid] += count

            meta_payload = {
                "set": sc or None,
                "number": num or None,
                "category": (card.get("category") or "").lower() or None,
                "trainerType": card.get("trainerType"),
                "energyType": card.get("energyType"),
                "aceSpec": card.get("aceSpec"),
            }
            per_deck_seen_meta[uid] = meta_payload

            info = uid_category.setdefault(uid, {})
            for field in ("category", "trainerType", "energyType", "aceSpec"):
                value = meta_payload.get(field)
                if value and field not in info:
                    info[field] = value

            if uid not in name_casing:
                name_casing[uid] = uid.split("::", 1)[0] if "::" in uid else uid

        for uid, tot in per_deck_counts.items():
            card_data[uid].append(tot)
            meta_payload = per_deck_seen_meta.get(uid, uid_meta.get(uid, {})) or {}
            if "::" in uid:
                uid_meta[uid] = meta_payload
            elif meta_payload and uid not in uid_meta:
                uid_meta[uid] = meta_payload

    sorted_card_keys = sorted(card_data.keys(), key=lambda k: len(card_data[k]), reverse=True)

    report_items = []
    for rank, uid in enumerate(sorted_card_keys, 1):
        counts_list, found_count = card_data[uid], len(card_data[uid])
        dist_counter = Counter(counts_list)

        card_obj = {
            "rank": rank,
            "name": name_casing[uid],
            "found": found_count,
            "total": deck_total,
            "pct": round((found_count / deck_total) * 100, 2) if deck_total else 0,
            "dist": [
                {
                    "copies": c,
                    "players": p,
                    "percent": round((p / found_count) * 100, 2) if found_count else 0,
                }
                for c, p in sorted(dist_counter.items())
            ],
        }

        meta = uid_meta.get(uid) or {}
        if "::" in uid:
            card_obj["set"] = meta.get("set")
            card_obj["number"] = meta.get("number")
            card_obj["uid"] = uid

        category_info = uid_category.get(uid)
        base_category = None
        trainer_type = None
        energy_type = None
        ace_spec = False

        if isinstance(category_info, dict):
            base_category = category_info.get("category") or meta.get("category")
            trainer_type = category_info.get("trainerType") or meta.get("trainerType")
            energy_type = category_info.get("energyType") or meta.get("energyType")
            ace_spec = category_info.get("aceSpec") or meta.get("aceSpec") or False
        elif category_info:
            base_category = category_info
        else:
            base_category = meta.get("category")
            trainer_type = meta.get("trainerType")
            energy_type = meta.get("energyType")
            ace_spec = meta.get("aceSpec") or False

        if trainer_type:
            card_obj["trainerType"] = trainer_type
        if energy_type:
            card_obj["energyType"] = energy_type
        if ace_spec:
            card_obj["aceSpec"] = True

        slug = compose_category_path(base_category, trainer_type, energy_type, ace_spec)
        if slug:
            card_obj["category"] = slug
        elif base_category:
            card_obj["category"] = base_category

        report_items.append(card_obj)

    return {"deckTotal": deck_total, "items": report_items}


def resolve_canonical_uid(uid, synonyms, canonicals):
    """Mirror shared/synonyms.ts getCanonicalCardFromData so build-time indexes
    key by the same canonical UID the frontend resolves at read time.

    For UIDs (contain '::') only the explicit synonyms map is consulted (cards
    with the same name but different abilities must not merge). For name-only
    identifiers, canonicals wins, then synonyms as a fallback.
    """
    if not uid:
        return uid
    if "::" in uid:
        return (synonyms or {}).get(uid, uid)
    if canonicals and uid in canonicals:
        return canonicals[uid]
    return (synonyms or {}).get(uid, uid)


def scrape_card_print_variations(session, set_code, number):
    print(f"  Checking print variations for {set_code}/{number}...")

    number_variants = build_number_variants(number)
    if not number_variants:
        return []

    headers = {"User-Agent": "Mozilla/5.0"}
    soup = None
    for variant in number_variants:
        url = f"{LIMITLESS_BASE_URL}/cards/{set_code}/{variant}"
        resp = request_with_retries(session, "GET", url, headers=headers, timeout=HTTP_TIMEOUT, retries=2)
        if not resp:
            print(f"    Warning: Could not fetch print variations from {url}")
            continue
        soup = BeautifulSoup(resp.text, "html.parser")
        table = soup.find("table", class_="card-prints-versions")
        if table:
            break
        soup = None

    if soup is None:
        return []

    table = soup.find("table", class_="card-prints-versions")
    if not table:
        return []

    variations = []
    in_jp_section = False

    for row in table.find_all("tr"):
        th = row.find("th")
        if th and "JP. Prints" in th.get_text():
            in_jp_section = True
            continue

        if in_jp_section or th:
            continue

        cells = row.find_all("td")
        if len(cells) < 2:
            continue

        first_cell = cells[0]
        number_elem = first_cell.find("span", class_="prints-table-card-number")
        if not number_elem:
            continue

        card_num = number_elem.get_text(strip=True).lstrip("#")
        set_name_elem = first_cell.find("a")
        set_acronym = None

        # Match the set segment regardless of the card-number format so promo
        # numbers like TG24/GG05 parse to their real set instead of falling
        # through to the self-row branch below.
        href = set_name_elem.get("href", "") if set_name_elem else ""
        match = re.search(r"/cards/([A-Z0-9]+)/", href)
        if match:
            set_acronym = match.group(1)
        elif not href and set_code:
            # The card's own row on its Limitless page carries an anchor with
            # no href (you are already on it), so it has no set acronym.
            # Attribute it to the set being scraped — otherwise a page listing
            # only two prints yields a single usable row and the card never
            # reaches the 2-row cluster threshold (e.g. two-print cards like
            # Pecharunt).
            set_acronym = str(set_code).upper()

        if not set_acronym:
            continue

        normalized_num = normalize_card_number(card_num)
        if not normalized_num:
            continue

        price_usd = None
        price_link = cells[1].find("a", class_="card-price") if len(cells) >= 2 else None
        if price_link:
            price_text = price_link.get_text(strip=True)
            # Keep the comma class: "$1,141.18" against a comma-less pattern
            # parses as 1, which makes a bling print look like the cheapest in
            # its cluster.
            price_match = re.search(r"\$?\s*([\d,]*\d(?:\.\d+)?)", price_text)
            if price_match:
                try:
                    price_usd = float(price_match.group(1).replace(",", ""))
                except ValueError:
                    pass

        variations.append({"set": set_acronym, "number": normalized_num, "price_usd": price_usd})

    if variations:
        print(f"    Found {len(variations)} international print(s)")

    return variations


def _load_set_catalog():
    catalog_path = Path(__file__).parent / "data" / "set-catalog.json"
    with catalog_path.open(encoding="utf-8") as f:
        return json.load(f)


_SET_CATALOG_DATA = _load_set_catalog()
# sets is ordered newest-first, so a larger index means an older set.
_SET_RELEASE_INDEX = {entry["code"]: index for index, entry in enumerate(_SET_CATALOG_DATA["sets"])}
_PROMO_SETS = set(_SET_CATALOG_DATA["promoSets"])
_CANONICAL_BASIC_ENERGY_NAMES = set(_SET_CATALOG_DATA["basicEnergyNames"])
_ENERGY_SETS = set(_SET_CATALOG_DATA["energySets"])
_CLASSIC_COLLECTION_SETS = set(_SET_CATALOG_DATA["classicCollectionSets"])

_SET_BY_CODE = {entry["code"]: entry for entry in _SET_CATALOG_DATA["sets"]}

# Unknown sets are treated as newest: they are either brand-new sets missing
# from the catalog or oddball products, and neither should win "oldest".
_UNKNOWN_SET_INDEX = -1

_ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def is_set_legal_at(set_code, as_of_date):
    """Was the set standard-legal on the given ISO date? Window is [legalFrom, legalUntil)."""
    entry = _SET_BY_CODE.get(str(set_code).upper()) if set_code else None
    legal_from = entry.get("legalFrom") if entry else None
    if not legal_from or legal_from > as_of_date:
        return False
    legal_until = entry.get("legalUntil")
    return legal_until is None or as_of_date < legal_until


def _print_existed_at(set_code, as_of_date):
    # A print "existed" on a date unless its set is dated and became legal only
    # later. Undated sets are pre-era products that certainly existed already.
    entry = _SET_BY_CODE.get(str(set_code).upper()) if set_code else None
    legal_from = entry.get("legalFrom") if entry else None
    return not legal_from or legal_from <= as_of_date


def _release_index(set_code):
    if not set_code:
        return _UNKNOWN_SET_INDEX
    return _SET_RELEASE_INDEX.get(str(set_code).upper(), _UNKNOWN_SET_INDEX)


def _normalize_price(value):
    if isinstance(value, (int, float)) and value >= 0:
        return float(value)
    return None


def _number_sort_key(number):
    match = re.match(r"^(\d+)([A-Za-z]*)$", str(number or ""))
    if not match:
        return (10**9, str(number or ""))
    return (int(match.group(1)), match.group(2).upper())


def _is_classic_collection(variation):
    return str(variation.get("set", "")).upper() in _CLASSIC_COLLECTION_SETS and str(
        variation.get("number", "")
    ).upper().startswith("CC")


def choose_canonical_print(variations, card_name, as_of_date=None):
    """Pick the print a player would actually buy for a standard deck.

    Oldest standard-legal print that is still cheap, skipping high-rarity
    reprints (secret rares, gold energies) and hard-to-find promos. Basic
    energies invert the age rule: they are worthless, so take the newest
    cheap print instead.

    With as_of_date (ISO YYYY-MM-DD), standard legality is evaluated on that
    date instead of today — the rolling canonical for a
    historical event uses the event's start date. Prints from sets not yet
    legal on the date are treated as nonexistent. Prices remain today's
    scrape; the accessibility rule is kept as an approximation.

    Mirror of chooseCanonicalPrint in shared/data/canonicalPrint.ts — keep the two
    implementations in sync.
    """
    if not variations:
        return None

    if as_of_date is None:
        as_of_date = datetime.now(timezone.utc).date().isoformat()
    elif not _ISO_DATE_RE.match(str(as_of_date)):
        raise ValueError(f'choose_canonical_print: invalid as_of_date "{as_of_date}" (expected YYYY-MM-DD)')

    # 0. Classic Collection reprints (CEL CC12, 30C CC9) never name a card
    #    while it has any other print.
    variations = [v for v in variations if not _is_classic_collection(v)] or list(variations)

    # 1. Standard legality on the date. If nothing is legal (a fully rotated
    #    card in historical data), fall back to every print that existed on it.
    pool = [v for v in variations if is_set_legal_at(v.get("set"), as_of_date)]
    if not pool:
        pool = [v for v in variations if _print_existed_at(v.get("set"), as_of_date)] or list(variations)

    # 2. Accessibility. Strike collector-priced prints, and prints with no
    #    price at all when priced alternatives exist. A print is accessible
    #    when it costs no more than twice the cheapest print, with $0.50 of
    #    absolute slack so penny-priced cards do not strike prints over noise.
    prices = [p for p in (_normalize_price(v.get("price_usd")) for v in pool) if p is not None]
    if prices:
        cap = max(min(prices) * 2, min(prices) + 0.5)
        affordable = [
            v for v in pool
            if _normalize_price(v.get("price_usd")) is not None
            and _normalize_price(v.get("price_usd")) <= cap
        ]
        if affordable:
            pool = affordable

    # 3. Prefer non-promo prints; promos stay only for promo-only cards.
    non_promo = [v for v in pool if str(v.get("set", "")).upper() not in _PROMO_SETS]
    if non_promo:
        pool = non_promo

    want_newest = card_name in _CANONICAL_BASIC_ENERGY_NAMES

    # 3.5. Basic energies prefer the dedicated energy sets (SVE/MEE) outright:
    #      energy prints are rarely priced, so the accessibility cap cannot
    #      strike the collector reprints in main sets (e.g. OBF 230 gold Fire),
    #      and the newest-print rule would otherwise hand energies to whatever
    #      bling reprint shipped last.
    if want_newest:
        energy_prints = [v for v in pool if str(v.get("set", "")).upper() in _ENERGY_SETS]
        if energy_prints:
            pool = energy_prints

    # 4. Basic energies take the newest remaining print, everything else the
    #    oldest. Ties break by lower collector number, then lower price: within
    #    a set the regular print carries the lower number, and a meta-spiked
    #    regular print must still beat a transiently cheaper collector version
    #    (the accessibility cap is the price gate; below it, number decides).
    def sort_key(var):
        index = _release_index(var.get("set"))
        price = _normalize_price(var.get("price_usd"))
        return (
            index if want_newest else -index,
            _number_sort_key(var.get("number")),
            price if price is not None else float("inf"),
        )

    canonical = min(pool, key=sort_key)

    price_str = f"${canonical.get('price_usd', 'N/A')}" if canonical.get("price_usd") else "N/A"
    print(
        f"    {card_name}: Selected {canonical['set']}~{canonical['number']} ({price_str}) "
        f"from {len(variations)} prints"
    )

    return canonical


def determine_placement_tags(placing: Any, players: Any) -> List[str]:
    place = int(placing) if isinstance(placing, (int, float)) or str(placing).isdigit() else None
    field_size = int(players) if isinstance(players, (int, float)) or str(players).isdigit() else None
    if not place or not field_size or place <= 0 or field_size <= 1:
        return []

    tags: List[str] = []

    for rule in PLACEMENT_TAG_RULES:
        if field_size >= rule["minPlayers"] and place <= rule["maxPlacing"]:
            tags.append(rule["tag"])

    for rule in PERCENT_TAG_RULES:
        if field_size < rule["minPlayers"]:
            continue
        cutoff = max(1, int((field_size * rule["fraction"] + 0.999999999)))
        if place <= cutoff:
            tags.append(rule["tag"])

    return tags


def to_card_entries(decklist: Dict[str, Any], card_types_db: Dict[str, Any]) -> List[Dict[str, Any]]:
    if not isinstance(decklist, dict):
        return []

    cards: List[Dict[str, Any]] = []
    for section_name, entries in decklist.items():
        if not isinstance(entries, list):
            continue

        section = str(section_name or "").lower().strip()
        category = "trainer"
        if section == "pokemon":
            category = "pokemon"
        elif section == "energy":
            category = "energy"

        for item in entries:
            count = int(item.get("count") or 0)
            if count <= 0:
                continue
            set_code = str(item.get("set") or "").upper().strip()
            number = normalize_card_number(item.get("number"))
            card = {
                "count": count,
                "name": str(item.get("name") or "Unknown Card").strip(),
                "set": set_code,
                "number": number,
                "category": category,
            }
            cards.append(enrich_card_entry(card, card_types_db))

    return cards


def build_deck_hash(cards: List[Dict[str, Any]]) -> str:
    canonical_card_list = sorted(
        [f"{c.get('count', 0)}x{c.get('name', '')}{c.get('set', '')}{c.get('number', '')}" for c in cards]
    )
    return hashlib.sha1(json.dumps(canonical_card_list).encode("utf-8")).hexdigest()


def extract_player_outcome(player_tp_id: int, match_row: Dict[str, Any]) -> str:
    p1_id = match_row.get("p1_id")
    p2_id = match_row.get("p2_id")
    winner = match_row.get("winner")

    if p2_id is None or p1_id is None:
        if winner == player_tp_id:
            return "bye"
        if winner == -1:
            return "unpaired"
        if winner == 0:
            return "tie"
        return "unknown"

    if winner == 0:
        return "tie"
    if winner == -1:
        return "double_loss"
    if winner == player_tp_id:
        return "win"
    if winner == p1_id or winner == p2_id:
        return "loss"
    return "unknown"


def canonical_match_key(match_row: Dict[str, Any]) -> Optional[str]:
    round_num = match_row.get("round")
    phase = match_row.get("phase") or 0
    p1_id = match_row.get("p1_id")
    p2_id = match_row.get("p2_id")

    if round_num is None or p1_id is None:
        return None

    if p2_id is None:
        return f"r{round_num}:p{phase}:solo:{p1_id}"

    lo = min(p1_id, p2_id)
    hi = max(p1_id, p2_id)
    return f"r{round_num}:p{phase}:{lo}:{hi}"


def ensure_archetype(value: Optional[str]) -> str:
    v = (value or "").strip()
    return v if v else "Unknown"


def tokenize_for_matching(text: Any) -> List[str]:
    normalized = re.sub(r"[‘’']s\b", "s", str(text or ""), flags=re.IGNORECASE)
    normalized = normalized.replace("_", " ").lower()
    return [token for token in re.split(r"[^a-z0-9]+", normalized) if token]


def extract_archetype_keywords(name: Any) -> List[str]:
    return [token for token in tokenize_for_matching(name) if token not in ARCHETYPE_DESCRIPTOR_TOKENS]


def format_card_number(raw: Any) -> Optional[str]:
    if raw is None:
        return None
    text = str(raw).strip()
    if not text:
        return None
    match = re.match(r"^(\d+)([A-Za-z]*)$", text)
    if not match:
        return text.upper()
    digits, suffix = match.group(1), match.group(2) or ""
    return f"{digits.zfill(3)}{suffix.upper()}"


def build_thumbnail_id(set_code: Any, number: Any) -> Optional[str]:
    formatted_number = format_card_number(number)
    set_value = str(set_code or "").upper().strip()
    if not formatted_number or not set_value:
        return None
    return f"{set_value}/{formatted_number}"


_EVOLVED_V_RE = re.compile(r"\bV(?:STAR|MAX|-UNION)$", re.IGNORECASE)


def _evolved_v_rank(name: Any) -> int:
    """A VSTAR, VMAX or V-UNION faces its deck over the V every list plays beside it.

    Mirror of evolvedVRank in shared/data/archetypes/presentation.ts.
    """
    return 1 if _EVOLVED_V_RE.search(str(name or "").strip()) else 0


def _infer_name_thumbnails(items: List[Dict[str, Any]], keyword_set: set) -> List[str]:
    candidates = []
    for index, item in enumerate(items):
        try:
            pct = float(item.get("pct"))
        except (TypeError, ValueError):
            continue
        if pct < AUTO_THUMB_REQUIRED_PCT:
            continue
        category = str(item.get("category") or "").lower()
        if category and "pokemon" not in category:
            continue
        thumbnail_id = build_thumbnail_id(item.get("set"), item.get("number"))
        if not thumbnail_id:
            continue
        card_tokens = extract_archetype_keywords(item.get("name") or "")
        match_count = sum(1 for token in card_tokens if token in keyword_set)
        if match_count == 0:
            continue
        candidates.append(
            {
                "id": thumbnail_id,
                "matchCount": match_count,
                "stage": _evolved_v_rank(item.get("name")),
                "pct": pct,
                "index": index,
                "tokens": card_tokens,
            }
        )

    if not candidates:
        return []

    candidates.sort(key=lambda c: (-c["matchCount"], -c["stage"], -c["pct"], c["index"]))

    selected: List[str] = []
    covered: set = set()
    for candidate in candidates:
        covers_new = any(token in keyword_set and token not in covered for token in candidate["tokens"])
        if not covers_new and selected:
            continue
        if candidate["id"] in selected:
            continue
        selected.append(candidate["id"])
        for token in candidate["tokens"]:
            if token in keyword_set:
                covered.add(token)
        if len(selected) >= AUTO_THUMB_MAX or len(covered) >= len(keyword_set):
            break

    return selected


def main():
    tournament_input = os.environ.get("LIMITLESS_INPUT") or os.environ.get("LIMITLESS_URL")
    anonymize = os.environ.get("ANONYMIZE", "false").lower() == "true"

    r2_account_id = os.environ.get("R2_ACCOUNT_ID")
    r2_access_key_id = os.environ.get("R2_ACCESS_KEY_ID")
    r2_secret_access_key = os.environ.get("R2_SECRET_ACCESS_KEY")
    r2_bucket_name = os.environ.get("R2_BUCKET_NAME", "ciphermaniac-reports")

    if not tournament_input:
        print("Error: LIMITLESS_INPUT (or LIMITLESS_URL) environment variable not set")
        sys.exit(1)

    if LOCAL_EXPORT_DIR:
        print(f"Local export mode enabled (output -> {LOCAL_EXPORT_DIR})")
        r2_client = None
    else:
        if not all([r2_account_id, r2_access_key_id, r2_secret_access_key]):
            print("Error: R2 credentials not set")
            sys.exit(1)

        r2_client = r2.make_r2_client(r2_account_id, r2_access_key_id, r2_secret_access_key)

    card_types_db = load_card_types_database(r2_client, r2_bucket_name)
    session = requests.Session()

    try:
        labs_code, source_url, mapped_limitless_url = resolve_reference_to_labs_code(tournament_input, session)
    except Exception as exc:
        print(f"Error resolving tournament input '{tournament_input}': {exc}")
        sys.exit(1)

    tournament_id = int(labs_code)
    print(f"Resolved tournament input '{tournament_input}' -> Labs code {labs_code} (ID {tournament_id})")

    labs_page_meta = fetch_labs_page_metadata(labs_code, session)
    tournament_meta = fetch_labs_tournament(session, tournament_id)
    standings = fetch_labs_standings(session, tournament_id)

    # Build tournament metadata
    tournament_name = repair_text(tournament_meta.get("name")) or labs_page_meta.get("name") or f"Tournament {labs_code}"
    date_text = repair_text(tournament_meta.get("date")) or labs_page_meta.get("dateText") or ""
    tournament_name = repair_text(tournament_name) or f"Tournament {labs_code}"
    start_date_iso, start_date_text = parse_start_date(date_text)
    players_total = int(tournament_meta.get("players") or labs_page_meta.get("players") or len(standings) or 0)

    metadata = {
        "name": tournament_name,
        "sourceUrl": source_url,
        "sourceUrlInput": tournament_input,
        "sourceLimitlessUrl": mapped_limitless_url,
        "labsCode": labs_code,
        "tournamentId": tournament_id,
        "division": DIVISION,
        "date": date_text,
        "format": None,
        "players": players_total,
        "fetchedAt": datetime.now(timezone.utc).isoformat(),
        "reportVersion": REPORT_VERSION,
        "startDate": start_date_iso,
        "startDateText": start_date_text,
        "country": labs_page_meta.get("country") or tournament_meta.get("country"),
        "city": tournament_meta.get("city"),
        "type": tournament_meta.get("type"),
        "updatedAt": tournament_meta.get("updated_at"),
        "completed": tournament_meta.get("completed"),
        "started": tournament_meta.get("started"),
        "playersRound1": tournament_meta.get("players_r1"),
        "decklists": tournament_meta.get("decklists"),
        "rk9Id": tournament_meta.get("rk9_id"),
        "playlatamId": tournament_meta.get("playlatam_id"),
    }

    # Build full participant table from standings
    participants = []
    for row in standings:
        tp_id = row.get("tp_id")
        if tp_id is None:
            continue
        tp_id = int(tp_id)
        participants.append(
            {
                "tpId": tp_id,
                "playerId": row.get("player_id"),
                "name": anonymize_name(str(row.get("name") or "Unknown Player"), anonymize),
                "country": row.get("country"),
                "placement": row.get("placement"),
                "points": row.get("points"),
                "wins": row.get("wins"),
                "losses": row.get("losses"),
                "ties": row.get("ties"),
                "opw": row.get("opw"),
                "oopw": row.get("opw2"),
                "madePhase2": int(row.get("day2") or 0) == 1,
                "madeTopCut": int(row.get("topcut") or 0) == 1,
                "decklistPublished": int(row.get("decklist") or 0) == 1,
                "deckId": row.get("deck_id"),
                "deckName": row.get("deck_name"),
                "icons": row.get("icons"),
                "dropRound": row.get("drop_round"),
                "dropped": int(row.get("dropped") or 0) == 1,
                "dqed": int(row.get("dqed") or 0) == 1,
                "late": int(row.get("late") or 0) == 1,
            }
        )

    participants.sort(key=lambda item: (item.get("placement") is None, item.get("placement") or 999999, item["name"]))

    decklist_rows = [row for row in standings if int(row.get("decklist") or 0) == 1 and row.get("tp_id") is not None]

    print(f"Fetched standings: {len(standings)} players")
    print(f"Decklist players to process: {len(decklist_rows)}")

    # Concurrently fetch decklists + matches for decklist players
    fetched_player_payloads = {}

    def fetch_player_payload(row):
        tp_id = int(row.get("tp_id"))
        decklist = fetch_player_decklist(session, tournament_id, tp_id)
        matches = fetch_player_matches(session, tournament_id, tp_id)
        return tp_id, decklist, matches

    with ThreadPoolExecutor(max_workers=max(1, FETCH_CONCURRENCY)) as executor:
        futures = {executor.submit(fetch_player_payload, row): int(row.get("tp_id")) for row in decklist_rows}
        for future in as_completed(futures):
            tp_id = futures[future]
            try:
                player_tp_id, decklist_payload, matches_payload = future.result()
                fetched_player_payloads[player_tp_id] = {
                    "decklist": decklist_payload,
                    "matches": matches_payload,
                }
            except Exception as exc:
                print(f"Warning: failed to fetch payload for tp_id={tp_id}: {exc}")
                fetched_player_payloads[tp_id] = {"decklist": None, "matches": []}

    # Build deck analytics rows and per-player matches
    all_decks = []
    player_matches = []
    canonical_matches_map: Dict[str, Dict[str, Any]] = {}

    for row in decklist_rows:
        tp_id = int(row.get("tp_id"))
        payload = fetched_player_payloads.get(tp_id, {"decklist": None, "matches": []})
        decklist_payload = payload.get("decklist")
        cards = to_card_entries(decklist_payload if isinstance(decklist_payload, dict) else {}, card_types_db)

        if not cards:
            # Decklist marked published but payload missing/empty: exclude from deck analytics.
            continue

        deck_hash = build_deck_hash(cards)
        placement = row.get("placement")
        made_phase2 = int(row.get("day2") or 0) == 1
        made_topcut = int(row.get("topcut") or 0) == 1

        success_tags = determine_placement_tags(placement, players_total)
        if made_phase2 and "phase2" not in success_tags:
            success_tags.append("phase2")
        if made_topcut and "topcut" not in success_tags:
            success_tags.append("topcut")

        deck = {
            "id": deck_hash[:10],
            "deckId": row.get("deck_id"),
            "player": anonymize_name(str(row.get("name") or "Unknown Player"), anonymize),
            "playerId": str(tp_id),
            "country": row.get("country"),
            "placement": placement,
            "archetype": ensure_archetype(row.get("deck_name")),
            "archetypeId": row.get("deck_id"),
            "cards": cards,
            "deckHash": deck_hash,
            "tournamentId": str(tournament_id),
            "tournamentName": tournament_name,
            "tournamentDate": start_date_iso,
            "tournamentPlayers": players_total,
            "tournamentFormat": None,
            "tournamentPlatform": "offline",
            "tournamentOrganizer": None,
            "deckSource": "limitless-labs",
            "successTags": success_tags,
            "madePhase2": made_phase2,
            "madeTopCut": made_topcut,
            "hasDecklist": True,
        }

        all_decks.append(deck)
        for match_row in payload.get("matches") or []:
            round_num = match_row.get("round")
            if round_num is None:
                continue

            p1_id = match_row.get("p1_id")
            p2_id = match_row.get("p2_id")

            if p1_id == tp_id:
                opponent_id = p2_id
                opponent_name = match_row.get("p2_name")
                opponent_country = match_row.get("p2_country")
                opponent_deck = match_row.get("p2_deck_name") or match_row.get("p2_deck")
            elif p2_id == tp_id:
                opponent_id = p1_id
                opponent_name = match_row.get("p1_name")
                opponent_country = match_row.get("p1_country")
                opponent_deck = match_row.get("p1_deck_name") or match_row.get("p1_deck")
            else:
                opponent_id = p2_id
                opponent_name = match_row.get("p2_name")
                opponent_country = match_row.get("p2_country")
                opponent_deck = match_row.get("p2_deck_name") or match_row.get("p2_deck")

            outcome = extract_player_outcome(tp_id, match_row)

            player_match = {
                "id": f"{tp_id}:r{round_num}",
                "playerId": tp_id,
                "playerName": anonymize_name(str(row.get("name") or "Unknown Player"), anonymize),
                "opponentId": opponent_id,
                "opponentName": anonymize_name(str(opponent_name or ""), anonymize) if opponent_name else None,
                "opponentCountry": opponent_country,
                "opponentArchetype": ensure_archetype(opponent_deck) if opponent_deck else None,
                "playerArchetype": deck.get("archetype"),
                "round": round_num,
                "phase": match_row.get("phase"),
                "table": match_row.get("table"),
                "completed": int(match_row.get("completed") or 0) == 1,
                "winnerCode": match_row.get("winner"),
                "outcome": outcome,
                "madePhase2": made_phase2,
                "madeTopCut": made_topcut,
            }
            player_matches.append(player_match)

            match_key = canonical_match_key(match_row)
            if not match_key:
                continue
            if match_key not in canonical_matches_map:
                canonical_matches_map[match_key] = {
                    "key": match_key,
                    "round": match_row.get("round"),
                    "phase": match_row.get("phase"),
                    "table": match_row.get("table"),
                    "completed": int(match_row.get("completed") or 0) == 1,
                    "player1Id": match_row.get("p1_id"),
                    "player2Id": match_row.get("p2_id"),
                    "winnerCode": match_row.get("winner"),
                    "player1Name": anonymize_name(str(match_row.get("p1_name") or ""), anonymize)
                    if match_row.get("p1_name")
                    else None,
                    "player2Name": anonymize_name(str(match_row.get("p2_name") or ""), anonymize)
                    if match_row.get("p2_name")
                    else None,
                    "player1Country": match_row.get("p1_country"),
                    "player2Country": match_row.get("p2_country"),
                    "player1Archetype": ensure_archetype(match_row.get("p1_deck_name") or match_row.get("p1_deck"))
                    if match_row.get("p1_deck") or match_row.get("p1_deck_name")
                    else None,
                    "player2Archetype": ensure_archetype(match_row.get("p2_deck_name") or match_row.get("p2_deck"))
                    if match_row.get("p2_deck") or match_row.get("p2_deck_name")
                    else None,
                }

    all_decks.sort(key=lambda d: (d.get("placement") is None, d.get("placement") or 999999, d.get("player") or ""))
    player_matches.sort(key=lambda m: (m.get("round") or 0, m.get("playerId") or 0))

    if start_date_iso and tournament_name:
        folder_name = f"{start_date_iso}, {sanitize_for_path(tournament_name)}"
    elif tournament_name:
        folder_name = sanitize_for_path(tournament_name)
    else:
        folder_name = f"Tournament {labs_code}"

    source_decklists = {int(deck["playerId"]): deck["cards"] for deck in all_decks}
    supplemented = merge_supplemental_decks(participants, source_decklists, supplemental_decks(folder_name))
    if supplemented:
        print(f"  Added {supplemented} decklist(s) Labs does not carry, from a committed backfill")
    source_match_rows = [
        {
            "round": record.get("round"),
            "phase": record.get("phase"),
            "table": record.get("table"),
            "completed": record.get("completed"),
            "p1_id": record.get("player1Id"),
            "p2_id": record.get("player2Id"),
            "winner": record.get("winnerCode"),
        }
        for record in canonical_matches_map.values()
    ]
    source_event = build_labs_source_event(
        labs_code, metadata, participants, source_decklists, source_match_rows
    )
    emit_source_path = os.environ.get("EMIT_SOURCE_EVENT")
    if LOCAL_EXPORT_DIR and not emit_source_path:
        emit_source_path = str(Path(LOCAL_EXPORT_DIR) / "source-events" / f"{folder_name}.json")
    if emit_source_path:
        output_path = Path(emit_source_path)
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(json.dumps(source_event, separators=(",", ":")), encoding="utf-8")
        print(f"  ✓ Emitted Labs source record to {output_path}")
    else:
        repository = Path(__file__).resolve().parents[2]
        with tempfile.NamedTemporaryFile(mode="w", suffix=".json", encoding="utf-8") as handle:
            json.dump(source_event, handle, separators=(",", ":"))
            handle.flush()
            subprocess.run(
                ["npx", "--no-install", "tsx", ".github/scripts/event-cli.ts", "publish-source", "--input", handle.name],
                cwd=repository,
                check=True,
            )

    print("\n✓ Process complete!")
    print(f"  Tournament: {folder_name}")
    print(f"  Participants: {len(participants)}")
    print(f"  Decks (analytics): {len(all_decks)}")
    print(f"  Player matches: {len(player_matches)}")
    print("  Published: immutable event pending production promotion")


if __name__ == "__main__":
    main()
