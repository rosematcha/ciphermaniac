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
