"""TCGCSV's daily price archives: download one day and read its group price files.

The archives are PPMd .7z files, so reading them needs a 7z binary (7zz/7z/7za).
"""

import json
import shutil
import subprocess
import sys
import time

ARCHIVE_URL = "https://tcgcsv.com/archive/tcgplayer/prices-{date}.ppmd.7z"


def find_7z():
    """Locate a 7z binary capable of the PPMd archives, or exit loudly."""
    for name in ("7zz", "7z", "7za"):
        if shutil.which(name):
            return name
    print("Error: no 7z binary found (need 7zz, 7z, or 7za for PPMd archives)")
    sys.exit(1)


def download_archive(date_str, cache_dir, user_agent):
    """Download one day's price archive; returns path or None if unavailable.

    Retries transient network failures with backoff and writes atomically via a
    temp file so a killed download never leaves a truncated .7z behind. A 404
    (no archive for that day) returns None rather than raising.
    """
    import requests
    path = cache_dir / f"prices-{date_str}.ppmd.7z"
    if path.exists():
        return path
    url = ARCHIVE_URL.format(date=date_str)

    last_error = None
    for attempt in range(1, 6):
        try:
            response = requests.get(url, timeout=120, headers={"User-Agent": user_agent})
            if response.status_code == 404:
                return None
            response.raise_for_status()
            tmp = path.with_suffix(path.suffix + ".part")
            tmp.write_bytes(response.content)
            tmp.replace(path)
            return path
        except requests.RequestException as error:
            last_error = error
            print(f"    download {date_str} attempt {attempt} failed: {error}", flush=True)
            time.sleep(min(2 ** attempt, 30))
    raise RuntimeError(f"Failed to download {date_str} after retries: {last_error}")


def extract_group_prices(seven_zip, archive_path, date_str, group_ids, cache_dir):
    """Extract the needed group price files; returns {group_id: [price records]}."""
    out_dir = cache_dir / "extracted"
    include_paths = [f"{date_str}/3/{gid}/prices" for gid in group_ids]
    subprocess.run(
        [seven_zip, "x", "-y", str(archive_path), f"-o{out_dir}", *include_paths],
        check=True, capture_output=True
    )
    prices_by_group = {}
    for gid in group_ids:
        prices_file = out_dir / date_str / "3" / str(gid) / "prices"
        if not prices_file.exists():
            continue
        data = json.loads(prices_file.read_text())
        if data.get("success"):
            prices_by_group[gid] = data.get("results", [])
    return prices_by_group
