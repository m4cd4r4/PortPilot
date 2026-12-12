"""How it works: the parts and the loop between them.

Writes how-it-works.png and .svg (760 wide) and how-it-works-narrow.png and .svg (460
wide, same layout with the parts' names wrapped) for phones and narrow columns.

Laid out the way the system sits (docs/REFERENCE.md, src/main, mcp-server, plugin/hooks):

- Left, white card: PortPilot. One line per part, each on the same row as the thing it
  acts on: the port scanner (src/main/portScanner.js), the browser profiles
  (src/core/browserProfiles.js), the MCP server and plugin (mcp-server, plugin/), and the
  crash watch (plugin/hooks/crash-core.mjs). At the bottom, the store,
  portpilot-config.json, outlined in the accent: apps, profiles and the run record.
- Right, grey title: what PortPilot leaves unchanged. Four rows, numbered and coloured as in
  every other figure, each with a pill saying when it acts and a line saying what it does.
- Arrows: one per row, in that row's colour, from the part to the thing it acts on.
- The return arrow closes the loop: every start is stamped with who started it (you, or the
  Claude session) and kept in the run record (mcp-server stampStart, runHistory).
- Bottom left: the VS Code extension and the web portal, which read the same store.
"""

from pathlib import Path

from concepts import ASK, BROWSERS, LIST, RECORD
from figkit import PALETTE, Canvas

INK, MUTED = PALETTE["ink"], PALETTE["grey_ink"]

TITLE = "PortPilot sits beside your tools and changes none of them"

ROWS = [
    # concept, label, part on the left (lines), when it acts, what it does, mono
    (LIST, "Your dev servers", ["port scanner"], "on every scan",
     "port, state and page, whoever started it", False),
    (BROWSERS, "Brave or Chrome", ["browser profiles"], "on Start",
     "own sign-ins, own debug port", False),
    (ASK, "Claude Code", ["MCP server", "+ plugin"], "when it needs one",
     "start_browser(for: ...) -> cdpUrl", True),
    (RECORD, "A crashed app", ["crash watch"], "when it exits",
     "exit code and last stderr line", False),
]

WIDE = {
    "size": (760, 450), "title": [TITLE], "wrap_parts": False,
    "left": (24, 62, 260, 362), "right": (400, 62, 736, 362), "row_y0": 116, "row_pitch": 58,
    "store": (40, 322, 204, 30), "return_x": (568, 204), "return_y": 392,
    "return_label": (386, 412), "ext": (24, 384, 176, 52),
}
NARROW = {
    "size": (460, 600), "title": ["PortPilot sits beside your tools", "and changes none of them"],
    "wrap_parts": True,
    "left": (16, 92, 150, 452), "right": (180, 92, 444, 452), "row_y0": 150, "row_pitch": 72,
    "store": (28, 398, 110, 44), "return_x": (312, 104), "return_y": 474,
    "return_label": (300, 496), "ext": (16, 514, 176, 52),
}


def draw(L, stem):
    c = Canvas(*L["size"])
    for j, line in enumerate(L["title"]):
        c.text(32 if not L["wrap_parts"] else 20, 40 + 26 * j, line, size=19, weight=600)
    lx0, ly0, lx1, ly1 = L["left"]
    rx0, ry0, rx1, ry1 = L["right"]

    left = c.card(lx0, ly0, lx1 - lx0, ly1 - ly0)
    lin = (left[0] + 10, left[1] + 4, left[2] - 10, left[3] - 4)
    c.text(lx0 + 16, ly0 + 26, "PortPilot", size=14, weight=600, within=lin)
    right = c.card(rx0, ry0, rx1 - rx0, ry1 - ry0)
    rin = (right[0] + 10, right[1] + 4, right[2] - 10, right[3] - 4)
    c.text(rx0 + 16, ry0 + 26, "Your tools (unchanged)", size=14, weight=600, color=MUTED,
           within=rin)

    for i, (concept, label, part, when, does, mono) in enumerate(ROWS):
        y = L["row_y0"] + L["row_pitch"] * i
        colour = concept["colour"]
        lines = part if L["wrap_parts"] else [" ".join(part)]
        for j, line in enumerate(lines):
            c.text(lx0 + 16, y + 4 + 16 * j, line, size=12, within=lin)
        c.arrow([(lx1 + 2, y), (rx0 - 2, y)], colour, lw=2.2, size=8 if L["wrap_parts"] else 9)
        bx = rx0 + 26
        c.badge(bx, y, concept["n"], colour)
        c.text(bx + 16, y + 4.5, label, size=13, weight=600, within=rin)
        if L["wrap_parts"]:  # the pill drops under the label, the line under the pill
            pill = c.pill(bx + 16, y + 12, when, colour, size=10.5, pad=7, h=19)
            dy = 47
        else:
            pill_x = bx + 16 + c.measure(label, 13, 600) + 8
            pill = c.pill(pill_x, y - 11, when, colour, size=11, pad=8, h=21)
            dy = 25
        assert pill[2] <= rin[2], f"pill {when!r} runs out of the tools card"
        c.text(bx + 16, y + dy, does, size=10.5 if mono else 11.5, mono=mono, color=MUTED,
               within=rin)

    sx, sy, sw, sh = L["store"]  # the store
    store = c.rect(sx, sy, sw, sh, fill=PALETTE["bg"], stroke=LIST["colour"], lw=1.6,
                   radius=7, z=3)
    sin = (store[0] + 6, store[1], store[2] - 6, store[3])
    if L["wrap_parts"]:
        c.text(sx + 10, sy + 19, "config +", size=11, weight=500, mono=True, within=sin)
        c.text(sx + 10, sy + 36, "run record", size=11, color=MUTED, within=sin)
    else:
        c.text(sx + 12, sy + 20, "config", size=11.5, weight=500, mono=True, within=sin)
        c.text(sx + 66, sy + 20, "apps, profiles, runs", size=11.5, color=MUTED, within=sin)

    # the return arrow: every start, stamped with who started it
    (from_x, to_x), ry = L["return_x"], L["return_y"]
    c.arrow([(from_x, ry1 + 2), (from_x, ry), (to_x, ry), (to_x, store[3] + 1)],
            LIST["colour"], lw=2, dash=(6, 4))
    c.text(*L["return_label"], "each run, and who started it", size=12, anchor="center")

    ex, ey, ew, eh = L["ext"]  # the extension and the portal read the store
    ext = c.card(ex, ey, ew, eh)
    ein = (ext[0] + 8, ext[1] + 2, ext[2] - 8, ext[3] - 2)
    mid = ex + ew / 2
    c.text(mid, ey + 21, "VS Code, web portal", size=12, weight=600, anchor="center", within=ein)
    c.text(mid, ey + 38, "read the same store", size=11, color=MUTED, anchor="center",
           within=ein)
    arrow_x = min(mid, store[0] + 30)
    c.arrow([(arrow_x, ey - 1), (arrow_x, store[3] + 1)], MUTED, lw=1.6, size=8)

    c.save(Path(__file__).with_name(stem))


def main():
    draw(WIDE, "how-it-works")
    draw(NARROW, "how-it-works-narrow")


if __name__ == "__main__":
    main()
