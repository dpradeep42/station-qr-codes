"""Run with Python Playwright and Chromium installed (or set CHROMIUM_PATH)."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import threading
import unittest

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PREFIX = "/station-qr-codes/"
STATES = {s["name"]: s for s in json.loads((ROOT / "data/stations.json").read_text())["states"]}


class StaticHandler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if not self.path.startswith(PREFIX):
            self.send_error(404)
            return
        self.path = "/" + self.path[len(PREFIX):]
        if self.path.startswith("/qr/"):
            self.server.qr_requests.append(self.path)
            if self.path in self.server.failures:
                self.send_error(503)
                return
        super().do_GET()

    def log_message(self, *args):
        pass


class StationApp(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), partial(StaticHandler, directory=str(ROOT)))
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.server.server_port}{PREFIX}"
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        self.server.failures = set()
        self.server.qr_requests = []
        self.context = self.browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        self.page = self.context.new_page()
        self.errors = []
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        self.page.goto(self.base)
        expect(self.page.get_by_role("heading", name="Railway Station QR Codes")).to_be_visible()
        self.page.wait_for_function("!!navigator.serviceWorker.controller")

    def tearDown(self):
        self.context.close()
        self.assertEqual(self.errors, [])

    def search(self, query, code):
        self.page.get_by_role("searchbox").fill(query)
        expect(self.page.locator(".sub")).to_contain_text(query)
        expect(self.page.locator(".card .code").first).to_have_text(code)

    def test_search_pin_and_reopen_offline(self):
        for query, code in [("Vizag", "VSKP"), ("Visakhapatnam", "VSKP"),
                            ("Vishakapatnam", "VSKP"), ("Vijayawada Junction", "BZA"),
                            ("MAS", "MAS"), ("SC", "SC")]:
            with self.subTest(query=query):
                self.search(query, code)
        expect(self.page.locator(".card .cd").first).to_have_text("Telangana")
        self.page.locator(".card").first.click()
        self.page.get_by_role("button", name="Pin station", exact=True).click()
        expect(self.page.locator("#m-offline")).to_have_text("Saved offline")
        self.page.locator("#m-close").click()
        self.page.locator("#brand").click()
        pin = self.page.locator(".pin-card").filter(has_text="SECUNDERABAD")
        expect(pin).to_contain_text("Saved offline")
        self.context.set_offline(True)
        self.page.reload()
        expect(pin).to_contain_text("Saved offline")
        pin.click()
        self.page.wait_for_function("document.querySelector('#m-img').naturalWidth > 0")
        self.page.get_by_role("button", name="Unpin station").click()
        self.page.locator("#m-close").click()
        expect(pin).to_have_count(0)
        self.page.reload()
        expect(self.page.locator(".scard").first).to_be_visible()
        expect(pin).to_have_count(0)

    def test_saved_page_filters_cache_entries_and_reloads_offline(self):
        self.page.get_by_role("link", name="Saved offline 0").click()
        expect(self.page.get_by_role("heading", name="Saved offline")).to_be_visible()
        expect(self.page.locator("#saved-results [role=status]")).to_contain_text("No saved QR codes yet")
        self.page.locator("#brand").click()
        self.page.locator('a[href="#/state/puducherry"]').click()
        self.page.locator("#dl-state").click()
        expect(self.page.locator("#dl-meta")).to_contain_text("Puducherry · 4 of 4 saved offline.")
        self.page.locator("#dl-cancel").click()
        self.search("Vizag", "VSKP")
        self.page.locator(".card").first.click()
        self.page.get_by_role("button", name="Pin station", exact=True).click()
        expect(self.page.locator("#m-offline")).to_have_text("Saved offline")
        self.page.locator("#m-close").click()
        self.page.locator("#brand").click()
        self.page.get_by_role("link", name="Saved offline", exact=False).click()
        expect(self.page.locator(".card")).to_have_count(5)
        saved = self.page.get_by_label("Search saved stations")
        saved.fill("Vizag")
        expect(saved).to_be_focused()
        expect(self.page.locator(".card .code")).to_have_text("VSKP")
        saved.fill("does-not-exist")
        expect(self.page.locator("#saved-results [role=status]")).to_contain_text("No saved stations match")
        saved.fill("")
        expect(self.page.locator(".card")).to_have_count(5)
        self.context.set_offline(True)
        self.page.reload()
        expect(self.page.locator(".card")).to_have_count(5)
        saved.fill("VSKP")
        self.page.get_by_role("button", name="VISAKHAPATNAM VSKP QR").click()
        self.page.wait_for_function("document.querySelector('#m-img').naturalWidth > 0")

    def test_remove_download_preserves_pin_and_requires_explicit_resave(self):
        self.search("Vizag", "VSKP")
        self.page.locator(".card").first.click()
        self.page.locator("#m-pin").click()
        expect(self.page.locator("#m-offline")).to_have_text("Saved offline")
        self.page.locator("#m-close").click()
        self.page.locator("#brand").click()
        self.page.get_by_role("link", name="Saved offline", exact=False).click()
        self.page.get_by_role("button", name="VISAKHAPATNAM VSKP QR").click()
        self.context.set_offline(True)
        self.page.get_by_role("button", name="Remove download").click()
        expect(self.page.locator("#saved-results [role=status]")).to_contain_text("Download removed for VISAKHAPATNAM")
        expect(self.page.locator(".card")).to_have_count(0)
        self.page.reload()
        expect(self.page.locator(".card")).to_have_count(0)
        self.context.set_offline(False)
        self.page.locator("#brand").click()
        self.page.locator(".pin-card").filter(has_text="VISAKHAPATNAM").click()
        self.page.wait_for_function("document.querySelector('#m-img').naturalWidth > 0")
        expect(self.page.locator("#m-pin")).to_have_text("Unpin station")
        expect(self.page.locator("#m-offline")).to_have_text("QR not saved offline")
        self.page.get_by_role("button", name="Save QR offline").click()
        expect(self.page.locator("#m-offline")).to_have_text("Saved offline")

    def test_multi_select_removes_only_confirmed_qrs_across_searches(self):
        self.page.locator('a[href="#/state/puducherry"]').click()
        self.page.locator("#dl-state").click()
        expect(self.page.locator("#dl-meta")).to_contain_text("4 of 4 saved offline")
        self.page.locator("#dl-cancel").click()
        self.page.locator("#brand").click()
        self.page.get_by_role("link", name="Saved offline", exact=False).click()
        cards = self.page.locator("#saved-results .card")
        expect(cards).to_have_count(4)
        codes = cards.locator(".code").all_text_contents()
        self.page.get_by_role("button", name="Start selection").focus()
        self.page.keyboard.press("Enter")
        expect(cards.first).to_be_focused()
        expect(cards.first).to_have_attribute("aria-pressed", "true")
        search = self.page.get_by_label("Search saved stations")
        search.fill(codes[1])
        expect(self.page.locator("#saved-selected")).to_have_text("1 selected (1 outside search)")
        self.page.get_by_role("button", name="Select all results (1)", exact=True).tap()
        expect(cards).to_have_count(1)
        expect(cards.first).to_have_attribute("aria-pressed", "true")
        expect(self.page.locator("#saved-selected")).to_have_text("2 selected (1 outside search)")
        self.page.get_by_role("button", name="Remove selected").click()
        expect(self.page.locator("#saved-confirm-text")).to_contain_text("Remove 2 offline downloads")
        self.page.locator("#saved-cancel").click()
        expect(self.page.locator("#saved-selected")).to_have_text("2 selected (1 outside search)")
        search.fill("")
        expect(self.page.locator("#saved-selected")).to_have_text("2 selected")
        expect(cards).to_have_count(4)
        self.context.set_offline(True)
        self.page.get_by_role("button", name="Remove selected").click()
        self.page.get_by_role("button", name="Remove downloads", exact=True).click()
        expect(self.page.locator("#saved-results [role=status]")).to_contain_text("2 downloads removed")
        expect(cards.locator(".code")).to_have_text(codes[2:])
        self.page.reload()
        expect(cards.locator(".code")).to_have_text(codes[2:])

    def test_saved_long_press_selects_first_qr_and_short_tap_open_stays(self):
        self.search("Vizag", "VSKP")
        self.page.locator(".card").first.click()
        self.page.locator("#m-pin").click()
        expect(self.page.locator("#m-offline")).to_have_text("Saved offline")
        self.page.locator("#m-close").click()
        self.page.locator("#brand").click()
        self.page.get_by_role("link", name="Saved offline", exact=False).click()
        card = self.page.get_by_role("button", name="VISAKHAPATNAM VSKP QR")
        card.click()
        expect(self.page.get_by_role("dialog")).to_be_visible()
        self.page.locator("#m-close").click()
        press = {"pointerId": 47, "pointerType": "touch", "isPrimary": True,
                 "button": 0, "clientX": 100, "clientY": 100}
        card.dispatch_event("pointerdown", press)
        self.page.locator("body").dispatch_event("pointermove", {**press, "clientY": 140})
        self.page.locator("body").dispatch_event("pointerup", press)
        expect(self.page.get_by_role("button", name="Done")).to_have_count(0)
        card.dispatch_event("pointerdown", press)
        expect(card).to_have_attribute("aria-pressed", "true")
        self.page.locator("body").dispatch_event("pointerup", press)
        card.dispatch_event("click", {"detail": 1})
        expect(self.page.locator("#saved-selected")).to_have_text("1 selected")
        expect(self.page.get_by_role("dialog")).to_have_count(0)
        card.tap()
        expect(self.page.locator("#saved-selected")).to_be_hidden()
        expect(self.page.get_by_role("button", name="Done", exact=True)).to_be_hidden()
        expect(self.page.get_by_role("button", name="Remove selected")).to_be_hidden()
        expect(self.page.locator("#saved-select-all")).to_be_hidden()
        expect(card).not_to_have_attribute("aria-pressed", "false")
        card.tap()
        expect(self.page.get_by_role("dialog")).to_be_visible()

    def test_select_all_includes_unrendered_downloads(self):
        urls = list(dict.fromkeys(t["qr"] for state in STATES.values()
                                 for t in state["stations"] if t.get("qr")))[:65]
        self.page.evaluate("""async urls => {
            const cache = await caches.open('station-qr-images-v1');
            await Promise.all(urls.map(url => cache.put(url, new Response('fixture'))));
        }""", urls)
        self.page.goto(self.base + "#/saved")
        cards = self.page.locator("#saved-results .card")
        expect(cards).to_have_count(60)
        card = cards.nth(3)
        card.scroll_into_view_if_needed()
        box = card.bounding_box()
        touch = {"x": box["x"] + box["width"] / 2, "y": box["y"] + box["height"] / 2}
        cdp = self.context.new_cdp_session(self.page)
        cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [touch]})
        expect(card).to_have_attribute("aria-pressed", "true")
        cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        expect(self.page.locator("#saved-selected")).to_have_text("1 selected")
        all_button = self.page.get_by_role("button", name="Select all (65)", exact=True)
        expect(all_button).to_be_in_viewport()
        all_button.tap()
        expect(self.page.locator("#saved-selected")).to_have_text("65 selected")
        expect(all_button).to_be_disabled()
        self.page.get_by_role("button", name="Remove selected").tap()
        expect(self.page.locator("#saved-confirm-text")).to_contain_text("Remove 65 offline downloads")
        self.page.get_by_role("button", name="Cancel", exact=True).tap()
        self.page.get_by_role("button", name="Done", exact=True).tap()
        expect(self.page.locator("#saved-results [role=status]")).to_contain_text("65 of 65")
        expect(self.page.locator("#saved-selected")).to_be_hidden()

    def test_partial_state_download_and_retry(self):
        state = STATES["Puducherry"]
        urls = ["/" + t["qr"] for t in state["stations"]]
        self.server.failures = set(urls)
        self.page.locator('a[href="#/state/puducherry"]').click()
        self.page.locator("#dl-state").click()
        summary = self.page.locator("#dl-meta")
        expect(summary).to_contain_text(f"Puducherry · 0 of {len(urls)} saved offline")
        self.server.failures.remove(urls[0])
        retry = self.page.get_by_role("button", name="Retry failed downloads")
        retry.click()
        expect(summary).to_contain_text(f"Puducherry · 1 of {len(urls)} saved offline")
        first_requests = self.server.qr_requests.count(urls[0])
        self.server.failures.clear()
        retry.click()
        expect(summary).to_have_text(f"Puducherry · {len(urls)} of {len(urls)} saved offline.")
        expect(retry).to_be_hidden()
        expect(self.page.locator(".grid .badge-off:visible")).to_have_count(len(urls))
        self.assertEqual(self.server.qr_requests.count(urls[0]), first_requests)

    def test_pin_can_retry_after_failure(self):
        station = next(t for t in STATES["Tamil Nadu"]["stations"] if t["code"] == "MAS")
        self.server.failures.add("/" + station["qr"])
        self.search("MAS", "MAS")
        self.page.locator(".card").first.click()
        self.page.locator("#m-pin").click()
        expect(self.page.locator("#m-offline")).to_contain_text("Could not save")
        self.server.failures.clear()
        self.page.locator("#m-save").click()
        expect(self.page.locator("#m-offline")).to_have_text("Saved offline")
        expect(self.page.locator("#m-save")).to_be_hidden()
        self.page.wait_for_function("document.querySelector('#m-img').naturalWidth > 0")

    def test_phone_layout_and_offline_controls(self):
        for width in [320, 390, 768, 1280]:
            self.page.set_viewport_size({"width": width, "height": 844})
            self.assertLessEqual(self.page.locator("body").evaluate("body => body.scrollWidth"), width)
            if width <= 390:
                cards = self.page.locator(".scard")
                self.assertEqual(cards.nth(0).bounding_box()["y"], cards.nth(1).bounding_box()["y"])
        expect(self.page.locator("#dl-all")).to_be_hidden()
        self.page.locator("#off-panel summary").click()
        expect(self.page.locator("#dl-all")).to_be_visible()


if __name__ == "__main__":
    unittest.main()
