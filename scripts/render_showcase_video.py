"""Film the local Studio. Requires Playwright Chromium, Pillow, and FFmpeg."""

import argparse
import json
import math
import subprocess
from bisect import bisect_right
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread

from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "docs/assets"
VIDEO = ASSETS / "burin-vec-showcase.mp4"
POSTER = ASSETS / "studio-poster.png"
FPS, DURATION = 30, 26.4
TOTAL = round(FPS * DURATION)
CUTS = {
    0: "proof", 48: "bench", 180: "portrait", 288: "views", 318: "bench", 360: "plate",
    438: "carve", 474: "relief", 582: "engraving", 630: "relief", 690: "pull", 732: "bench",
}
TAPS = {
    60: "[data-preset=copperplate]", 99: "[data-preset=woodcut]",
    138: "[data-preset=banknote]", 169: "#btn-flow-brush",
    297: "[data-view=vcarve]", 447: "[data-mat=walnut]", 462: "#btn-tearout-map",
    741: "#btn-tearout-map",
}
MIDS = [(a+b)//2 for a, b in zip(CUTS, [*list(CUTS)[1:], TOTAL])]
DETAILS = [75, 114, 153, 204, 218, 219, 252, 258, 267, 309, 327, 361, 390, 426,
           442, 465, 502, 576, 589, 616, 660, 696, 715, 780]
PRESS = [696, 699, 700, 702, 703, 731, 732, 740, 741]
MARKS = sorted(set(MIDS + DETAILS + PRESS))
GCODE = "burin-vec-lincoln-vcarve-grbl-60deg-mm.nc"


def ease(frame, start, end):
    return (1 - math.cos(math.pi * (frame-start)/(end-start))) / 2


def film(page, output, work):
    page.wait_for_function("window.__burinStats?.strokes > 0")
    page.evaluate("document.fonts.ready")
    page.evaluate(Path(__file__).with_name("showcase_camera.js").read_text())
    page.wait_for_function('!document.querySelector("#message").textContent')
    events = {}
    export = {}
    angles = {}

    def stats():
        return page.evaluate("window.__burinStats")

    def center(selector):
        return page.evaluate("camera.center", selector)

    def rest():
        page.mouse.move(1279, 899)

    def tap(selector):
        page.mouse.click(*center(selector))
        rest()

    def drag(at, first, last):
        page.mouse.move(*at)
        if first:
            page.mouse.down()
        elif last:
            page.mouse.up()
            rest()

    def check_angle(frame, target):
        measured = float(page.locator("#light-puck").get_attribute("aria-valuenow"))
        if abs(target - measured) > 1:
            raise ValueError(f"Lamp at {measured}°, expected {target}°")
        angles[frame] = measured

    def reflow(revision):
        page.wait_for_function("r => window.__burinStats.revision > r", arg=revision)

    assert stats()["wasmReady"] and stats()["plateId"] == "lincoln"
    rest()
    for n in range(TOTAL):
        changed = n in CUTS or n in TAPS
        if n in CUTS:
            print(f"{n:3}  {CUTS[n]}", flush=True)
            if n == 288:
                page.evaluate('camera.go("bench")')
                tap("#btn-flow-brush")
            page.evaluate("camera.go", CUTS[n])
        if n in TAPS:
            revision = stats()["revision"]
            tap(TAPS[n])
            page.evaluate("camera.animate", n)
            if n in (60, 99, 138):
                reflow(revision)
        if any(0 < n - start < 8 for start in TAPS):
            page.evaluate("camera.animate", n)
            changed = True
        for guide, start, end in [(1, 192, 216), (2, 240, 258)]:
            if start <= n <= end:
                if n == start:
                    revision = stats()["revision"]
                point = page.evaluate("camera.stroke", dict(guide=guide, t=(n-start)/(end-start)))
                drag(point, n == start, False)
                changed = True
            if n == end + 3:
                page.mouse.up()
                rest()
                reflow(revision)
                assert stats()["guideCount"] == guide
                changed = True
        if 327 <= n <= 426:
            if not output and n not in MARKS and n not in CUTS:
                continue
            angle = -135 + 195*ease(n, 327, 426)
            drag(page.evaluate("camera.sweep", angle), n == 327, n == 426)
            check_angle(n, angle)
            page.evaluate("() => new Promise(requestAnimationFrame)")
            changed = True
        if 591 <= n <= 615:
            value = 3.6 + 3.0*ease(n, 591, 615)
            drag(page.evaluate("camera.pitch", value), n == 591, n == 615)
            changed = True
        if n == 629:
            page.wait_for_function("!window.__burinStats.loading && window.__burinStats.pitchPx === 6.6")
        if n == 690:
            page.wait_for_function('!document.querySelector("#message").textContent')
            page.clock.install()
            page.clock.pause_at((page.evaluate("Date.now()") + 250) / 1000)
        if n > 690:
            page.clock.run_for(round(n*1000/FPS) - round((n-1)*1000/FPS))
        if n == 699:
            with page.expect_download() as pending:
                tap("#exp-gcode")
            download = pending.value
            filename = download.suggested_filename
            message = page.locator("#message").inner_text()
            assert filename == GCODE and filename in message
            path = download.path()
            assert path.stat().st_size and b"G1 " in path.read_bytes()
            export = dict(filename=filename, message=message, bytes=path.stat().st_size)
        if 699 <= n <= 703:
            assert bool(page.locator("#exp-gcode.inked").count()) == (n < 703)
            changed = True
        if 699 <= n <= 740:
            assert page.locator("#message").inner_text() == export["message"]
        if n == 741:
            assert not page.locator("#message").inner_text()
        if n in MARKS or n in TAPS or n in CUTS:
            events[n] = stats()
            assert not events[n]["error"]
        if (output and changed) or (not output and n in MARKS):
            png = page.screenshot(clip=dict(x=0, y=0, width=1280, height=720))
        if output:
            output.write(png)
            if n == TOTAL-1:
                (work / POSTER.name).write_bytes(png)
        elif n in MARKS:
            (work / f"frame-{n}.png").write_bytes(png)

    assert [events[n]["preset"] for n in (75, 114, 153)] == ["copperplate", "woodcut", "banknote"]
    a, b = events[576], events[660]
    assert a["material"] == b["material"] == "walnut"
    assert a["showTearoutMap"] and b["showTearoutMap"] and not events[780]["showTearoutMap"]
    assert a["pitchPx"] == 3.6 and b["pitchPx"] == 6.6
    assert a["tearoutFragilePct"] > 25 >= b["tearoutFragilePct"]
    return dict(cameras=page.evaluate("camera.poses"), cuts=CUTS, events=events, angles=angles, export=export)


def capture(work, output):
    handler = partial(SimpleHTTPRequestHandler, directory=ROOT / "web")
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            browser = pw.chromium.launch()
            page = browser.new_page(viewport={"width": 1280, "height": 900})
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.on("requestfailed", lambda request: errors.append(request.url))
            page.goto(f"http://127.0.0.1:{server.server_port}/")
            result = film(page, output, work)
            assert not errors, errors
            browser.close()
            return result
        finally:
            server.shutdown()


def review(work, dest, video, report):
    dest.mkdir(exist_ok=True, parents=True)
    if video:
        expr = "+".join(f"eq(n,{n})" for n in MARKS)
        subprocess.run(["ffmpeg", "-v", "error", "-i", video, "-vf", f"select='{expr}'",
                        "-fps_mode", "passthrough", "-start_number", "0", work / "shot-%d.png"], check=True)
    for i, n in enumerate(MARKS):
        src = work / (f"shot-{i}.png" if video else f"frame-{n}.png")
        (dest / f"frame-{n}.png").write_bytes(src.read_bytes())
    font = ImageFont.load_default(size=16)
    for name, frames in [("shots", MIDS), ("details", DETAILS), ("press", PRESS)]:
        sheet = Image.new("RGB", (3*568, math.ceil(len(frames)/3)*345), "#161211")
        draw = ImageDraw.Draw(sheet)
        for j, n in enumerate(frames):
            x, y = (j%3)*568+4, (j//3)*345
            shot = bisect_right(list(CUTS), n)
            draw.text((x, y+4), f"Shot {shot:02}    |    {n/FPS:05.2f} s    |    Frame {n}", font=font)
            with Image.open(dest / f"frame-{n}.png") as frame:
                sheet.paste(frame.resize((560, 315), Image.Resampling.LANCZOS), (x, y+26))
        sheet.save(dest / f"{name}.jpg", quality=95, subsampling=0)
    (dest / "film.json").write_text(json.dumps(report, indent=2) + "\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--preview", action="store_true", help="Only capture the review frames")
    parser.add_argument("--review-dir", type=Path, help="Save the contact sheets, frames and action log")
    args = parser.parse_args()
    if args.preview and not args.review_dir:
        parser.error("--preview needs --review-dir")
    ASSETS.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=ASSETS) as tmp:
        work = Path(tmp)
        video = None
        if args.preview:
            report = capture(work, None)
        else:
            video = work / VIDEO.name
            cmd = ["ffmpeg", "-v", "error", "-f", "image2pipe", "-vcodec", "png", "-framerate",
                   str(FPS), "-i", "-", "-f", "lavfi", "-i", f"anullsrc=r=48000:cl=stereo:d={DURATION}",
                   "-c:v", "libx264", "-profile:v", "main", "-level:v", "4.0", "-pix_fmt", "yuv420p",
                   "-crf", "17", "-preset", "medium", "-c:a", "aac", "-b:a", "192k", "-movflags",
                   "+faststart", video]
            with subprocess.Popen(cmd, stdin=subprocess.PIPE) as enc:
                report = capture(work, enc.stdin)
            if enc.returncode:
                raise subprocess.CalledProcessError(enc.returncode, cmd)
        if args.review_dir:
            review(work, args.review_dir, video, report)
        if video:
            video.replace(VIDEO)
            (work / POSTER.name).replace(POSTER)


if __name__ == "__main__":
    main()
