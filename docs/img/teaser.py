"""Teaser: Claude asks PortPilot for a server or a browser, and never picks a port.

Writes teaser.png and teaser.svg (760 wide, Claude Code left, PortPilot right) and
teaser-narrow.png and .svg (460 wide, Claude Code on top, PortPilot below) for phones.

The README's opening figure, and the hero on the product page. It shows the one idea a
newcomer needs: every local server and every signed-in browser sits in one list, each with
its port, and an agent asks that list for what it needs instead of starting a second copy
or opening a browser on a port it picked.

- Left, grey title: Claude Code, unchanged. Two real asks, as the MCP calls it makes:
  start_app for a server, start_browser with `for` for a browser.
- Right, outlined in the accent: PortPilot's list. Real rows, each with its port: a running
  app (the accent dot), a crashed one kept on record (4, purple), the browser profile that
  matches the ask (2, amber) and a second profile.
- Between them, blue (3): each ask goes to its row, and the answer comes back under the
  arrow: reuse the server that is already up, or the profile's cdpUrl, already signed in.
- Bottom, dashed grey: the counterfactual. Without PortPilot the same two jobs end in a
  second copy on the next port and a fresh browser with no sign-ins.

A sketch: the ports are names of rows, not measurements, and nothing is counted.
"""

from pathlib import Path

from matplotlib.patches import Circle

from concepts import ASK, BROWSERS, LIST, RECORD
from figkit import PALETTE, Canvas

INK, MUTED, GREY = PALETTE["ink"], PALETTE["grey_ink"], PALETTE["grey"]
GREEN, AMBER, BLUE, PURPLE = LIST["colour"], BROWSERS["colour"], ASK["colour"], RECORD["colour"]

TITLE = "Claude asks PortPilot for a server or a browser, and never picks a port"
ASKS = [  # (one line, wrapped), the answer that comes back
    ('start_app("examworthy-web")', ["start_app(", '"examworthy-web")'], "already up on :3000"),
    ('start_browser(for: "search console")', ["start_browser(for:", '"search console")'],
     "cdpUrl, signed in"),
]
ROWS = [  # name, port, line under or beside it, marker: dot colour or a concept badge
    ("examworthy-web", ":3000", "up", GREEN),
    ("harbor-api", ":8000", "crashed, exit 1", RECORD),
    ("google", ":9226", "search.google.com", BROWSERS),
    ("github", ":9240", "github.com", AMBER),
]
WITHOUT = [
    ("npm run dev", "a second copy on :3001"),
    ("chrome --remote-debugging-port=9222", "a fresh browser, signed out"),
]

WIDE = {
    "size": (760, 352), "title": [TITLE], "title_size": 18, "wrap": False,
    "claude": (24, 64, 300, 232), "pp": (440, 64, 736, 232),
    "ask_y": [114, 184], "row_y": [114, 142, 184, 212],
    "without": (24, 250, 736, 336),
}
NARROW = {
    "size": (460, 572), "title": ["Claude asks PortPilot for a server", "or a browser, and never picks a port"],
    "title_size": 19, "wrap": True,
    "claude": (16, 96, 444, 182), "pp": (16, 260, 444, 398),
    "ask_x": [32, 240], "arrow_x": [110, 330], "row_xy": [(32, 316), (32, 362), (240, 316), (240, 362)],
    "without": (16, 416, 444, 556),
}


def marker(c, x, y, m):
    if isinstance(m, dict):
        c.badge(x, y - 4, m["n"], m["colour"], r=8)
    else:
        c.ax.add_patch(Circle((x, y - 4), 4.5, facecolor=m, edgecolor="none", zorder=5))


def cards(c, L):
    cx0, cy0, cx1, cy1 = L["claude"]
    box = c.card(cx0, cy0, cx1 - cx0, cy1 - cy0)
    cin = (box[0] + 8, box[1] + 4, box[2] - 8, box[3] - 4)
    c.text(cx0 + 16, cy0 + 26, "Claude Code (unchanged)", size=14, weight=600, color=MUTED,
           within=cin)
    px0, py0, px1, py1 = L["pp"]
    box = c.card(px0, py0, px1 - px0, py1 - py0, stroke=GREEN, lw=2)
    pin = (box[0] + 8, box[1] + 4, box[2] - 8, box[3] - 4)
    c.badge(px0 + 22, py0 + 21, LIST["n"], GREEN)
    c.text(px0 + 38, py0 + 26, "PortPilot", size=14, weight=600, within=pin)
    return cin, pin


def wide(c, L, cin, pin):
    cx0, _, cx1, _ = L["claude"]
    px0, _, _, _ = L["pp"]
    for (line, _, answer), y in zip(ASKS, L["ask_y"]):
        c.text(cx0 + 16, y, line, size=11, mono=True, within=cin)
        c.arrow([(cx1 + 2, y - 4), (px0 - 2, y - 4)], BLUE, lw=2.2)
        c.text((cx1 + px0) / 2, y + 16, answer, size=11, color=BLUE, anchor="center")
    c.badge((cx1 + px0) / 2, (L["ask_y"][0] + L["ask_y"][1]) / 2 - 4, ASK["n"], BLUE)
    for (name, port, note, m), y in zip(ROWS, L["row_y"]):
        marker(c, px0 + 22, y, m)
        c.text(px0 + 38, y, name, size=11, weight=500, mono=True, within=pin)
        c.text(px0 + 142, y, port, size=11, mono=True, within=pin)
        c.text(px0 + 186, y, note, size=11, color=MUTED, within=pin)


def narrow(c, L, cin, pin):
    _, _, _, cy1 = L["claude"]
    _, py0, _, _ = L["pp"]
    for (_, lines, answer), x, ax in zip(ASKS, L["ask_x"], L["arrow_x"]):
        for j, line in enumerate(lines):
            c.text(x, 148 + 18 * j, line, size=11, mono=True, within=cin)
        c.arrow([(ax, cy1 + 2), (ax, py0 - 2)], BLUE, lw=2.2)
        c.text(ax + 10, (cy1 + py0) / 2 + 4, answer, size=11, color=BLUE)
    c.badge(262, (cy1 + py0) / 2 - 1, ASK["n"], BLUE)
    for (name, port, note, m), (x, y) in zip(ROWS, L["row_xy"]):
        marker(c, x + 6, y, m)
        c.text(x + 22, y, f"{name} {port}", size=11, weight=500, mono=True, within=pin)
        c.text(x + 22, y + 17, note, size=11, color=MUTED, within=pin)


def without(c, L):
    x0, y0, x1, y1 = L["without"]
    c.rect(x0, y0, x1 - x0, y1 - y0, stroke=GREY, lw=1.4, radius=10, dash=(5, 4), z=2)
    inner = (x0 + 8, y0 + 4, x1 - 8, y1 - 4)
    c.text(x0 + 16, y0 + 24, "without PortPilot", size=13, weight=600, color=MUTED, within=inner)
    for j, (cmd, result) in enumerate(WITHOUT):
        if L["wrap"]:
            y = y0 + 52 + 46 * j
            c.text(x0 + 16, y, cmd, size=11, mono=True, color=MUTED, within=inner)
            c.text(x0 + 16, y + 20, "→ " + result, size=11.5, color=INK, within=inner)
        else:
            y = y0 + 50 + 22 * j
            c.text(x0 + 16, y, cmd, size=11, mono=True, color=MUTED, within=inner)
            c.arrow([(x0 + 278, y - 4), (x0 + 318, y - 4)], GREY, lw=1.4, size=7)
            c.text(x0 + 328, y, result, size=11.5, color=INK, within=inner)


def draw(L, stem):
    c = Canvas(*L["size"])
    for j, line in enumerate(L["title"]):
        c.text(L["claude"][0] + 8, 40 + j * (L["title_size"] + 7), line, size=L["title_size"],
               weight=600)
    cin, pin = cards(c, L)
    (narrow if L["wrap"] else wide)(c, L, cin, pin)
    without(c, L)
    c.save(Path(__file__).with_name(stem))


def main():
    draw(WIDE, "teaser")
    draw(NARROW, "teaser-narrow")


if __name__ == "__main__":
    main()
