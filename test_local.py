#!/usr/bin/env python3
"""로컬 서버로 work/kyspc-newcomer/index.html 을 띄워 모바일(390x844) / 데스크톱(1280) 화면과
실제 /exec 백엔드 연동을 검증하고 스크린샷을 남긴다.

실행: KYSPC_ADMIN_PIN=15015 python3 work/kyspc-newcomer/test_local.py
"""
import asyncio
import http.server
import json
import os
import socketserver
import threading
import urllib.request
from pathlib import Path

from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent
WORKSPACE = ROOT.parent.parent
DOWN = WORKSPACE / "downloads"
ATT = WORKSPACE / "attachments" / "2026-12-25"
CARD_IMG = ATT / "12643-32c5c1b7b7a241bbb9abd66f36ec8ac0.jpg"
PHOTO_IMG = ATT / "12642-b628c3b8dea349bfa8a832dd1b8d4303.jpg"
EXEC_URL = "https://script.google.com/macros/s/AKfycbwQt8Aj4wbS18EqlupP1m0YfCIfbDrhstJzpUDd689Yy5MBUSuBQkn27aKy0L13mCzqGA/exec"
PORT = 8124
BASE = f"http://127.0.0.1:{PORT}/index.html"
ADMIN_PIN = os.environ.get("KYSPC_ADMIN_PIN", "")


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(ROOT), **kw)

    def log_message(self, *a):
        pass


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def start_server():
    srv = Server(("127.0.0.1", PORT), Handler)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    return srv


def admin_list():
    with urllib.request.urlopen(EXEC_URL + "?api=admin_list&pin=" + ADMIN_PIN, timeout=60) as r:
        return json.loads(r.read().decode("utf-8"))


def collect_errors(page, bag):
    page.on("console", lambda m: bag.append(f"console.{m.type}: {m.text}") if m.type == "error" else None)
    page.on("pageerror", lambda e: bag.append(f"pageerror: {e}"))


async def overflow_check(page):
    return await page.evaluate("""() => {
      const de = document.documentElement;
      const bad = [];
      const vw = window.innerWidth;
      document.querySelectorAll('body *').forEach(el => {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && (r.right > vw + 1 || r.left < -1)) {
          const cs = getComputedStyle(el);
          if (cs.position === 'fixed' || cs.display === 'none' || cs.visibility === 'hidden') return;
          if (el.closest('.tabs') || el.closest('.weekbar')) return;
          bad.push(el.tagName + '.' + (el.className || '') + ' right=' + Math.round(r.right));
        }
      });
      return { scrollW: de.scrollWidth, innerW: vw, offenders: bad.slice(0, 8) };
    }""")


def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + ((" :: " + str(detail)) if detail and not cond else ""))
    if not cond:
        raise SystemExit(1)


async def main():
    start_server()
    errors = []
    async with async_playwright() as pw:
        browser = await pw.chromium.launch()
        ctx = await browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                                        is_mobile=True, has_touch=True, locale="ko-KR")
        page = await ctx.new_page()
        collect_errors(page, errors)
        await page.goto(BASE, wait_until="domcontentloaded")
        await page.wait_for_selector(".wcard", timeout=40000)
        await page.wait_for_timeout(800)
        try:
            await page.wait_for_function("() => { const i = document.querySelector('.photo img'); return i && i.complete && i.naturalWidth > 0; }", timeout=30000)
        except Exception as ex:
            print("WARN photo wait:", ex)

        # ── 공개 화면 ──
        body = await page.inner_text("body")
        for t in ["KYSPC 새가족", "주님 안에서 한 가족이 되신 것을 환영합니다", "2026년 11월 8일 주일",
                  "조현우", "HyunWoo Cho", "2026.11.08", "등록", "휄로쉽", "윤태석 장로님", "남", "예"]:
            check(f"public view shows {t!r}", t in body)
        for t in ["1980.12.10", "703-220-2964", "y2k7998"]:
            check(f"public view hides {t!r}", t not in body)
        check("one card in latest week", await page.locator(".wcard").count() == 1)
        oc = await overflow_check(page)
        check("mobile no horizontal overflow (public)", oc["scrollW"] <= oc["innerW"] + 1 and not oc["offenders"], oc)

        # 사진 로드 확인
        img_ok = await page.evaluate("""() => { const i = document.querySelector('.photo img'); return i ? {w: i.naturalWidth, h: i.naturalHeight, src: i.currentSrc.slice(0,60)} : null; }""")
        check("hero photo loaded", bool(img_ok and img_ok["w"] > 200), img_ok)

        await page.screenshot(path=str(DOWN / "kyspc-newcomer-mobile.png"), full_page=True)

        # 사진 확대 모달
        await page.click(".photo")
        await page.wait_for_selector("#zoomOverlay:not([hidden])", timeout=5000)
        check("zoom modal opens", await page.is_visible("#zoomImg"))
        await page.click("#zoomClose")
        await page.wait_for_function("document.getElementById('zoomOverlay').hidden === true", timeout=5000)

        # 주 선택 바
        check("prev week disabled with single week", await page.is_disabled("#prevWeek"))
        await page.click("#allWeeks")
        await page.wait_for_timeout(300)
        body2 = await page.inner_text("body")
        check("all weeks view shows 전체 새가족", "전체 새가족" in body2)
        await page.fill("#searchInput", "조현우")
        await page.wait_for_timeout(400)
        check("search finds 조현우", await page.locator(".wcard").count() == 1 and "검색: 조현우" in (await page.inner_text("body")))
        await page.fill("#searchInput", "없는이름")
        await page.wait_for_timeout(400)
        check("search empty state", "검색 결과가 없습니다" in (await page.inner_text("body")))
        await page.fill("#searchInput", "")
        await page.wait_for_timeout(400)

        # ── 관리자 PIN ──
        if not ADMIN_PIN:
            print("SKIP admin UI tests (set KYSPC_ADMIN_PIN to run them)")
            await browser.close()
            return
        await page.click("#adminOpen")
        await page.wait_for_selector("#pinOverlay:not([hidden])", timeout=5000)
        await page.fill("#pinInput", "0000")
        await page.click("#pinOk")
        await page.wait_for_function("document.querySelector('#pinErr').textContent.length > 0", timeout=40000)
        check("wrong pin shows error", "PIN" in (await page.inner_text("#pinErr")), await page.inner_text("#pinErr"))
        await page.fill("#pinInput", ADMIN_PIN)
        await page.click("#pinOk")
        await page.wait_for_selector("#adminSheet:not([hidden])", timeout=30000)
        await page.wait_for_timeout(800)
        check("admin sheet opens on add tab", await page.is_visible("#paneAdd"))

        await page.screenshot(path=str(DOWN / "kyspc-newcomer-admin-mobile.png"))
        oc2 = await overflow_check(page)
        check("mobile no horizontal overflow (admin)", oc2["scrollW"] <= oc2["innerW"] + 1 and not oc2["offenders"], oc2)

        # OCR (키 미설정 → 안내)
        await page.set_input_files("#cardFile", str(CARD_IMG))
        await page.wait_for_selector("#cardPrev:not([hidden])", timeout=15000)
        check("card preview shown", await page.is_visible("#cardPrevImg"))
        await page.click("#ocrBtn")
        await page.wait_for_selector("#ocrNote:not([hidden])", timeout=40000)
        note = await page.inner_text("#ocrNote")
        check("ocr without key shows graceful notice", "OpenAI API 키" in note, note)

        # 수동 입력으로 폼 채워보기(값 확인만, 저장 안 함)
        await page.fill("#fNameKo", "홍길동")
        await page.click("#segStatus button[data-val='방문']")
        check("segment toggles", await page.get_attribute("#segStatus", "data-value") == "방문")
        await page.click("#addFam")
        check("family row added", await page.locator("#famRows .famrow").count() == 1)

        # 명단 관리 탭
        await page.click("#tabList")
        await page.wait_for_selector("#adminListBody .mitem", timeout=10000)
        lb = await page.inner_text("#adminListBody")
        check("admin list shows 조현우 공개", "조현우" in lb and "공개" in lb, lb[:120])
        check("admin list has 1 item", await page.locator("#adminListBody .mitem").count() == 1)

        # 설정 탭
        await page.click("#tabCfg")
        await page.wait_for_timeout(300)
        check("config title loaded", await page.input_value("#cfgTitle") == "KYSPC 새가족", await page.input_value("#cfgTitle"))
        check("key state shows unset", "설정되지 않았습니다" in (await page.inner_text("#keyState")), await page.inner_text("#keyState"))
        check("hide toggle default on", await page.is_checked("#cfgHide"))
        link_folder = await page.get_attribute("#linkFolder", "href")
        check("folder link present", bool(link_folder and "drive.google.com" in link_folder), link_folder)

        # 수정 → 저장 (기존 조현우 그대로)
        await page.click("#tabList")
        await page.wait_for_selector("#adminListBody .mitem", timeout=10000)
        await page.click("#adminListBody .mitem [data-act='edit']")
        await page.wait_for_timeout(500)
        check("edit loads name", await page.input_value("#fNameKo") == "조현우")
        check("edit loads visit", await page.input_value("#fVisit") == "2026-11-08")
        check("edit loads gender segment", await page.get_attribute("#segGender", "data-value") == "남")
        check("edit loads baptized segment", await page.get_attribute("#segBaptized", "data-value") == "예")
        check("edit loads referrer", await page.input_value("#fReferrer") == "윤태석 장로님")
        await page.click("#saveBtn")
        await page.wait_for_function("document.querySelector('#toast').textContent.indexOf('저장되었습니다') >= 0", timeout=60000)
        await page.wait_for_timeout(600)
        al = admin_list()
        check("still exactly 1 newcomer after edit-save", len(al["newcomers"]) == 1, len(al["newcomers"]))
        n = al["newcomers"][0]
        check("saved values intact", n["name_ko"] == "조현우" and n["dob"] == "1980-12-10" and n["phone_mobile"] == "703-220-2964"
              and n["email"] == "y2k7998@gmail.com" and n["status"] == "등록" and n["prev_church"] == "휄로쉽"
              and n["referrer"] == "윤태석 장로님" and n["visible"] is True and n["photo_url"].endswith("=w1600") and len(n["card_url"]) > 20,
              {k: n[k] for k in ["name_ko", "dob", "phone_mobile", "email", "status", "prev_church", "referrer", "visible"]})
        check("no duplicate upload on edit (card_url unchanged)", "081600" in n["card_url"] or "1NGR" in n["card_url"], n["card_url"])

        await page.screenshot(path=str(DOWN / "kyspc-newcomer-admin-list-mobile.png"))

        # 시트 관리자 화면 (관리자 정보 카드 표시)
        await page.click("#adminClose")
        await page.wait_for_timeout(500)
        body3 = await page.inner_text("body")
        check("admin mode card shows private fields", "1980.12.10" in body3 and "703-220-2964" in body3 and "원본 환영카드 보기" in body3)
        await page.screenshot(path=str(DOWN / "kyspc-newcomer-admin-card-mobile.png"), full_page=True)

        # 관리자 모드 종료
        await page.click("#adminOpen")
        await page.wait_for_selector("#adminSheet:not([hidden])", timeout=10000)
        await page.click("#tabCfg")
        await page.wait_for_timeout(300)
        await page.click("#exitAdmin")
        await page.wait_for_function("document.body.innerText.indexOf('1980.12.10') < 0 && document.querySelectorAll('.wcard').length === 1", timeout=40000)
        body4 = await page.inner_text("body")
        check("exit admin hides private data", "1980.12.10" not in body4 and "703-220-2964" not in body4)

        check("no console errors (mobile)", len(errors) == 0, errors[:5])

        # ── 데스크톱 ──
        ctx2 = await browser.new_context(viewport={"width": 1280, "height": 900}, locale="ko-KR")
        p2 = await ctx2.new_page()
        errs2 = []
        collect_errors(p2, errs2)
        await p2.goto(BASE, wait_until="domcontentloaded")
        await p2.wait_for_selector(".wcard", timeout=40000)
        await p2.wait_for_timeout(800)
        oc3 = await overflow_check(p2)
        check("desktop no horizontal overflow", oc3["scrollW"] <= oc3["innerW"] + 1 and not oc3["offenders"], oc3)
        await p2.screenshot(path=str(DOWN / "kyspc-newcomer-desktop.png"), full_page=True)
        check("no console errors (desktop)", len(errs2) == 0, errs2[:5])

        await browser.close()

    print("ALL CHECKS PASSED")


if __name__ == "__main__":
    asyncio.run(main())
