"""figkit: the shared drawing kit for README and product-page figures.

figkit 1.0.0. The same file is copied into each product repo's docs/img/ folder. Change it
in one place and copy it out again; keep the version line above in step.

What it gives a figure script:

- A canvas in pixel units, y pointing down, the same as SVG. 760 units wide by default.
- The palette: one product accent plus fixed hues in a fixed order (amber, blue, purple),
  and grey for anything the product leaves unchanged. Every product's figures then read as
  one family, and each concept keeps one colour in every figure.
- Cards, pills, numbered badges, bars, lines, arrows and brackets.
- Text in IBM Plex Sans, with IBM Plex Mono for anything a user types or sees in a
  terminal. Every label is measured when the figure is saved: a label that runs out of its
  box, off the canvas or into another label fails the build instead of shipping.
- save(stem) writes stem.png (2x) and stem.svg (text as paths, so no font is needed to
  view it, and no date stamp, so a rerun gives the same file).

Dev-only dependencies: matplotlib. The fonts are downloaded once, from IBM's own repo, to
~/.cache/figkit/fonts (or $FIGKIT_FONTS).
"""

from __future__ import annotations

import math
import os
import urllib.request
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.font_manager import FontProperties  # noqa: E402
from matplotlib.patches import FancyBboxPatch, Polygon  # noqa: E402

VERSION = "1.0.0"

# --- palette ---------------------------------------------------------------------------
# Hue slots from the Okabe-Ito set, chosen to stay apart for colour-blind readers.
# The accent is the product's own colour; set it per product with set_accent().
PALETTE = {
    "accent": "#0f8b7e",
    "amber": "#d58a00",
    "blue": "#2f6fdb",
    "purple": "#b4569a",
    "grey": "#9aa1aa",  # unchanged things, filled
    "grey_ink": "#5b626b",  # unchanged things, text and lines
    "bg": "#f2f5f8",  # the figure's own ground, so it reads on GitHub light and dark
    "card": "#ffffff",
    "line": "#d3d8de",
    "ink": "#1d2126",
    "on_colour": "#ffffff",
}


def set_accent(hex_colour: str) -> None:
    PALETTE["accent"] = hex_colour


# --- fonts -----------------------------------------------------------------------------
_FONT_FILES = {
    ("sans", 400): "plex-sans/fonts/complete/ttf/IBMPlexSans-Regular.ttf",
    ("sans", 500): "plex-sans/fonts/complete/ttf/IBMPlexSans-Medium.ttf",
    ("sans", 600): "plex-sans/fonts/complete/ttf/IBMPlexSans-SemiBold.ttf",
    ("mono", 400): "plex-mono/fonts/complete/ttf/IBMPlexMono-Regular.ttf",
    ("mono", 500): "plex-mono/fonts/complete/ttf/IBMPlexMono-Medium.ttf",
}
_FONT_URL = "https://raw.githubusercontent.com/IBM/plex/master/packages/"


def _font_dir() -> Path:
    return Path(os.environ.get("FIGKIT_FONTS", Path.home() / ".cache" / "figkit" / "fonts"))


def font(family: str = "sans", weight: int = 400) -> FontProperties:
    rel = _FONT_FILES[(family, weight)]
    path = _font_dir() / Path(rel).name
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        urllib.request.urlretrieve(_FONT_URL + rel, path)
    return FontProperties(fname=str(path))


# --- canvas ----------------------------------------------------------------------------
PX = 0.72  # points per canvas unit at 100 dpi


class Canvas:
    """A figure in pixel units, origin top left, y down."""

    def __init__(self, width: int = 760, height: int = 360, radius: int = 14):
        plt.rcParams["svg.fonttype"] = "path"
        plt.rcParams["svg.hashsalt"] = "figkit"
        plt.rcParams["lines.scale_dashes"] = False
        self.w, self.h = width, height
        self.fig = plt.figure(figsize=(width / 100, height / 100), dpi=100)
        self.fig.patch.set_alpha(0)
        self.ax = self.fig.add_axes([0, 0, 1, 1])
        self.ax.set_xlim(0, width)
        self.ax.set_ylim(height, 0)
        self.ax.set_aspect("equal")
        self.ax.axis("off")
        self._texts: list[tuple] = []  # (artist, within box, label)
        self.rect(0, 0, width, height, fill=PALETTE["bg"], radius=radius)

    # shapes ----------------------------------------------------------------------------
    def rect(self, x, y, w, h, fill="none", stroke=None, lw=1.0, radius=0, dash=None, z=1):
        patch = FancyBboxPatch(
            (x, y), w, h,
            boxstyle=f"round,pad=0,rounding_size={radius}" if radius else "square,pad=0",
            facecolor=fill, edgecolor=stroke or "none", linewidth=lw * PX,
            linestyle=(0, dash) if dash else "solid", zorder=z,
        )
        self.ax.add_patch(patch)
        return (x, y, x + w, y + h)

    def card(self, x, y, w, h, stroke=None, lw=1.0, radius=10):
        """A white card. Outline it in a concept colour to tie it to that concept."""
        return self.rect(x, y, w, h, fill=PALETTE["card"], stroke=stroke or PALETTE["line"],
                         lw=lw, radius=radius, z=2)

    def line(self, x1, y1, x2, y2, color, lw=1.5, dash=None, z=3):
        self.ax.plot([x1, x2], [y1, y2], color=color, linewidth=lw * PX,
                     linestyle=(0, dash) if dash else "solid", zorder=z,
                     solid_capstyle="butt", dash_capstyle="butt")

    def polyline(self, points, color, lw=1.5, dash=None, z=3):
        xs, ys = zip(*points)
        self.ax.plot(xs, ys, color=color, linewidth=lw * PX,
                     linestyle=(0, dash) if dash else "solid", zorder=z,
                     solid_joinstyle="miter")

    def arrowhead(self, x, y, angle, color, size=9, z=4):
        """A filled head with its tip at (x, y), pointing along angle (radians)."""
        bx, by = x - size * math.cos(angle), y - size * math.sin(angle)
        px, py = -math.sin(angle) * size * 0.45, math.cos(angle) * size * 0.45
        self.ax.add_patch(Polygon([(x, y), (bx + px, by + py), (bx - px, by - py)],
                                  closed=True, facecolor=color, edgecolor="none", zorder=z))

    def arrow(self, points, color, lw=2.0, dash=None, size=9):
        """A line through points, ending in a head at the last point."""
        (x1, y1), (x2, y2) = points[-2], points[-1]
        angle = math.atan2(y2 - y1, x2 - x1)
        end = (x2 - (size - 1) * math.cos(angle), y2 - (size - 1) * math.sin(angle))
        self.polyline(list(points[:-1]) + [end], color, lw=lw, dash=dash)
        self.arrowhead(x2, y2, angle, color, size=size)

    def bracket(self, x, y1, y2, color=None, tick=6, lw=1.5):
        """A square bracket opening left, from y1 to y2."""
        self.polyline([(x, y1), (x + tick, y1), (x + tick, y2), (x, y2)],
                      color or PALETTE["ink"], lw=lw)

    # text ------------------------------------------------------------------------------
    def text(self, x, y, s, size=12, weight=400, color=None, mono=False, anchor="left",
             within=None, z=6):
        """Text with its baseline at y. within=(x0, y0, x1, y1) is checked on save."""
        artist = self.ax.text(
            x, y, s, fontproperties=font("mono" if mono else "sans", weight),
            fontsize=size * PX, color=color or PALETTE["ink"], ha=anchor, va="baseline",
            zorder=z,
        )
        self._texts.append((artist, within, s))
        return artist

    def pill(self, x, y, label, color, filled=False, size=11.5, pad=10, h=22, anchor="left",
             weight=None):
        """A rounded label. Filled for an event, outlined for a 'when' tag. Returns its box."""
        w = self.measure(label, size, weight or (600 if filled else 400)) + 2 * pad
        if anchor == "center":
            x -= w / 2
        self.rect(x, y, w, h, fill=color if filled else PALETTE["card"],
                  stroke=None if filled else color, lw=1.4, radius=h / 2, z=4)
        box = (x, y, x + w, y + h)
        self.text(x + w / 2, y + h / 2 + size * 0.36, label, size=size,
                  weight=weight or (600 if filled else 400),
                  color=PALETTE["on_colour"] if filled else PALETTE["ink"],
                  anchor="center", within=box)
        return box

    def badge(self, cx, cy, n, color, r=9):
        """A numbered filled circle in a concept's colour."""
        circle = plt.Circle((cx, cy), r, facecolor=color, edgecolor="none", zorder=5)
        self.ax.add_patch(circle)
        self.text(cx, cy + r * 0.42, str(n), size=r * 1.25, weight=600,
                  color=PALETTE["on_colour"], anchor="center",
                  within=(cx - r, cy - r, cx + r, cy + r))

    def measure(self, s, size=12, weight=400, mono=False) -> float:
        """Width of s in canvas units."""
        renderer = self.fig.canvas.get_renderer()
        artist = self.ax.text(0, 0, s, fontproperties=font("mono" if mono else "sans", weight),
                              fontsize=size * PX)
        bb = artist.get_window_extent(renderer)
        artist.remove()
        return bb.width * self.w / (self.fig.get_figwidth() * self.fig.dpi)

    # checks and output -----------------------------------------------------------------
    def _boxes(self):
        renderer = self.fig.canvas.get_renderer()
        inv = self.ax.transData.inverted()
        out = []
        for artist, within, label in self._texts:
            bb = artist.get_window_extent(renderer)
            (x0, y0), (x1, y1) = inv.transform([(bb.x0, bb.y0), (bb.x1, bb.y1)])
            out.append(((min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1)), within, label))
        return out

    def check(self, margin=4):
        """Every label inside its box, inside the canvas, and clear of every other label."""
        self.fig.canvas.draw()
        boxes = self._boxes()
        errors = []
        for (x0, y0, x1, y1), within, label in boxes:
            bx = within or (margin, margin, self.w - margin, self.h - margin)
            if x0 < bx[0] - 0.5 or y0 < bx[1] - 0.5 or x1 > bx[2] + 0.5 or y1 > bx[3] + 0.5:
                errors.append(f"{label!r} at ({x0:.0f},{y0:.0f},{x1:.0f},{y1:.0f}) "
                              f"runs out of {tuple(round(v) for v in bx)}")
        for i, (a, _, la) in enumerate(boxes):
            for b, _, lb in boxes[i + 1:]:
                if a[0] < b[2] - 1 and b[0] < a[2] - 1 and a[1] < b[3] - 1 and b[1] < a[3] - 1:
                    errors.append(f"{la!r} overlaps {lb!r}")
        if errors:
            raise AssertionError("text does not fit:\n  " + "\n  ".join(errors))

    def save(self, stem: str | Path):
        self.check()
        stem = Path(stem)
        self.fig.savefig(stem.with_suffix(".png"), dpi=200, transparent=True)
        self.fig.savefig(stem.with_suffix(".svg"), transparent=True, metadata={"Date": None})
        plt.close(self.fig)
        print(f"wrote {stem.with_suffix('.png').name} and {stem.with_suffix('.svg').name}")
