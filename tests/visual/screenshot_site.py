"""Playwright screenshots of the website's stream timeline, from fixtures (aether-fm-dt0y).

Serves this checkout over http://localhost:8000, intercepts the three API calls
the page makes (timeline, station-info, auth) with the shared contract fixture,
pins the browser clock to the fixture's window end, and captures desktop and
phone screenshots. It also asserts the phone layout has no horizontal page
scroll (the timeline may scroll inside its own frame).

Run it in the Playwright container, not on the host:

  podman run --rm -v "$PWD":/site:Z -v /tmp/shots:/out:Z -w /site \\
      mcr.microsoft.com/playwright/python:v1.49.1-noble \\
      sh -c 'pip install -q playwright==1.49.1 && python tests/visual/screenshot_site.py /out'
"""

import json
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
FIXTURE = json.loads((ROOT / "tests" / "fixtures" / "stream-timeline-contract.json").read_text())
ORIGIN = "http://localhost:8000"
NOW = FIXTURE["window"]["end"]

TIMELINE = {
    "schema": "stream-timeline/1",
    "now": NOW,
    "tz": FIXTURE["tz"],
    "window": FIXTURE["window"],
    "items": FIXTURE["expected_listener_window"],
    "sources": {"planned": "schedule_time_slots", "actual": ["playback_events"]},
}
STATION = {
    "fictional_date": "January 25, 1995",
    "dj_name": "Chloe",
    "show_name": "Afternoon Drive with Chloe",
    "time_slot": "midday",
    "current_song": "Fishbone - Sunless Saturday",
    "current_track": {"artist": "Fishbone", "title": "Sunless Saturday"},
}
CORS = {
    "Access-Control-Allow-Origin": ORIGIN,
    "Access-Control-Allow-Credentials": "true",
    "Content-Type": "application/json",
}


def route_api(page):
    page.route("**/timeline/recent*", lambda r: r.fulfill(status=200, headers=CORS, body=json.dumps(TIMELINE)))
    page.route("**/station-info", lambda r: r.fulfill(status=200, headers=CORS, body=json.dumps(STATION)))
    page.route("**/auth/me", lambda r: r.fulfill(status=401, headers=CORS, body='{"detail":"Not authenticated"}'))


def shoot(browser, out: Path, name: str, viewport: dict, scheme: str):
    ctx = browser.new_context(viewport=viewport, color_scheme=scheme, device_scale_factor=2 if viewport["width"] < 500 else 1)
    page = ctx.new_page()
    page.clock.set_fixed_time(datetime.fromisoformat(NOW.replace("Z", "+00:00")))
    route_api(page)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(ORIGIN + "/index.html")
    page.wait_for_selector(".stl-clip")
    card = page.locator(".player-preview")
    card.scroll_into_view_if_needed()
    card.screenshot(path=str(out / f"{name}-player.png"))
    overflow = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
    # Open the accessible list and capture it too.
    page.click(".stl-listtoggle")
    card.screenshot(path=str(out / f"{name}-player-list.png"))
    clips = page.locator(".stl-clip").count()
    list_items = page.locator(".stl-list li").count()
    now_line = page.locator(".stl-now").inner_text()
    ctx.close()
    assert not errors, errors
    assert overflow <= 0, f"{name}: page scrolls horizontally by {overflow}px"
    return {"clips": clips, "list_items": list_items, "now_line": now_line, "page_overflow_px": overflow}


def main(out_dir: str):
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    server = subprocess.Popen([sys.executable, "-m", "http.server", "8000", "--bind", "127.0.0.1"], cwd=ROOT,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        time.sleep(1.0)
        with sync_playwright() as p:
            browser = p.chromium.launch()
            results = {
                "site-desktop": shoot(browser, out, "site-desktop", {"width": 1280, "height": 900}, "dark"),
                "site-phone": shoot(browser, out, "site-phone", {"width": 390, "height": 844}, "dark"),
            }
            browser.close()
    finally:
        server.terminate()
    print(json.dumps({"generated_at": datetime.now(timezone.utc).isoformat(), "results": results}, indent=2))


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "/out")
