#!/usr/bin/env python3
"""Build the animated profile banner: assets/banner-dark.svg and assets/banner-light.svg.

One scene, two palettes, so the themes can never drift apart. The SVG runs inside
GitHub's <img>: no script, no external fetches, so the Outfit font is subset and
embedded as base64 WOFF2, and the typing effect is pure SMIL.

Typing is exact, not guessed: a cover painted with the same background steps across
each line by the font's own advance widths, glyph by glyph (kerning is switched off in
the SVG so the browser lays text out on the same advances). No clip paths: Safari does
not repaint an animated clipPath inside <img>. Visitors who ask for reduced
motion get a still banner showing the first line.

Usage:
  python3 tools/build_banner.py                        # rebuild both SVGs from assets/fonts
  python3 tools/build_banner.py --subset-from Outfit[wght].ttf
                                                       # re-make the font subsets first
Needs fontTools and brotli (pip install fonttools brotli). SA English, no en or em dashes.
"""

from __future__ import annotations

import argparse
import base64
import sys
from pathlib import Path

from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parent.parent
FONTS = ROOT / "assets" / "fonts"
OUT = ROOT / "assets"

NAME = "Martin Carstens"
TAGLINES = [
    "Full-stack engineer",
    "Chrome extensions that ship",
    "Local-first AI tooling",
    "Building Get In Digital, Cape Town",
]
PROMPT = ">"

W, H = 1200, 300
X0 = 80
NAME_Y, NAME_SIZE = 137, 68
TAG_Y, TAG_SIZE = 206, 34

TYPE_S = 0.055   # seconds per glyph typed
HOLD_S = 1.7     # full line on screen
ERASE_S = 0.022  # seconds per glyph erased
GAP_S = 0.35     # empty prompt before the next line

PALETTES = {
    "dark": {
        "bg0": "#04111e", "bg1": "#0f1c31", "name": "#f3f7ff", "tag": "#3fc2ff",
        "prompt": "#18a5ff", "trace": "#18a5ff", "node": "#3fc2ff",
        "trace_opacity": "0.22", "glow": "#18a5ff", "dots": "0.28",
    },
    "light": {
        "bg0": "#f3f7ff", "bg1": "#e3ecfa", "name": "#04111e", "tag": "#0d7fd4",
        "prompt": "#0d7fd4", "trace": "#0d7fd4", "node": "#0d7fd4",
        "trace_opacity": "0.20", "glow": "#18a5ff", "dots": "0.22",
    },
}

# Circuit traces on the right: polylines in the 1200x300 frame, each ending in a node.
TRACES = [
    [(1200, 40), (1060, 40), (1030, 70), (900, 70)],
    [(1200, 92), (1110, 92), (1080, 122), (960, 122), (940, 102), (860, 102)],
    [(1200, 150), (1000, 150), (975, 175), (820, 175)],
    [(1200, 205), (1130, 205), (1100, 235), (980, 235)],
    [(1200, 262), (1040, 262), (1010, 232), (930, 232)],
    [(1145, 0), (1145, 30), (1120, 55), (1120, 74)],
    [(880, 0), (880, 24), (850, 54), (760, 54)],
]


def glyph_text() -> str:
    return "".join(sorted(set(NAME + "".join(TAGLINES) + PROMPT + " ")))


def make_subsets(source: Path) -> None:
    """Instance the variable font at each weight and subset it to the banner's glyphs."""
    from fontTools.subset import Options, Subsetter
    from fontTools.varLib.instancer import instantiateVariableFont

    for weight in (500, 700):
        font = TTFont(source)
        instantiateVariableFont(font, {"wght": weight}, inplace=True)
        opts = Options()
        opts.flavor = "woff2"
        opts.layout_features = []
        opts.hinting = False
        opts.desubroutinize = True
        opts.name_IDs = ["*"]  # keep copyright and licence names (OFL requires them)
        sub = Subsetter(options=opts)
        sub.populate(text=glyph_text())
        sub.subset(font)
        font.flavor = "woff2"
        font.save(FONTS / f"outfit-{weight}.woff2")


class Metrics:
    def __init__(self, path: Path):
        self.font = TTFont(path)
        self.upm = self.font["head"].unitsPerEm
        self.cmap = self.font.getBestCmap()
        self.hmtx = self.font["hmtx"]

    def advance(self, ch: str, size: float) -> float:
        if ord(ch) not in self.cmap:
            sys.exit(f"build_banner: glyph {ch!r} is not in the subset; rerun with --subset-from")
        return self.hmtx[self.cmap[ord(ch)]][0] * size / self.upm

    def prefix_widths(self, text: str, size: float) -> list[float]:
        out, x = [0.0], 0.0
        for ch in text:
            x += self.advance(ch, size)
            out.append(x)
        return out


def b64(path: Path) -> str:
    return base64.b64encode(path.read_bytes()).decode("ascii")


def fmt(n: float) -> str:
    return f"{n:.2f}".rstrip("0").rstrip(".")


def timeline(m: Metrics) -> tuple[float, list[dict]]:
    """Per line: the step times and revealed widths that type it, hold it and erase it."""
    lines, t = [], 0.0
    for text in TAGLINES:
        widths = m.prefix_widths(text, TAG_SIZE)
        n = len(text)
        steps = [(t + i * TYPE_S, widths[i]) for i in range(n + 1)]
        hold_end = t + n * TYPE_S + HOLD_S
        steps += [(hold_end + (n - i) * ERASE_S, widths[i]) for i in range(n - 1, -1, -1)]
        end = hold_end + n * ERASE_S + GAP_S
        lines.append({"text": text, "steps": steps, "start": t, "end": end})
        t = end
    return t, lines


def discrete(steps: list[tuple[float, object]], total: float, before: object = 0.0, after: object = 0.0) -> tuple[str, str]:
    """values and keyTimes for a discrete SMIL animation spanning the whole loop."""
    pts = [(0.0, before)] + list(steps) + [(steps[-1][0] + 1e-3, after)]
    seen, vals, keys = set(), [], []
    for s, v in pts:
        k = round(min(s / total, 0.9999), 5)
        if k in seen:  # same instant: the later value wins
            vals[-1] = show(v)
            continue
        seen.add(k)
        keys.append(f"{k:g}")
        vals.append(show(v))
    return ";".join(vals), ";".join(keys)


def show(v: object) -> str:
    return fmt(v) if isinstance(v, (int, float)) else str(v)


def trace_path(points: list[tuple[int, int]]) -> str:
    return "M" + " L".join(f"{x} {y}" for x, y in points)


def trace_length(points: list[tuple[int, int]]) -> float:
    return sum(((x2 - x1) ** 2 + (y2 - y1) ** 2) ** 0.5 for (x1, y1), (x2, y2) in zip(points, points[1:]))


def build(theme: str, m500: Metrics, m700: Metrics) -> str:
    p = PALETTES[theme]
    total, lines = timeline(m500)
    dur = f"{fmt(total)}s"
    tag_x = X0 + m500.advance(PROMPT, TAG_SIZE) + 14
    name_w = m700.prefix_widths(NAME, NAME_SIZE)[-1]

    typing, covers, motion = [], [], []

    # Typing, built to work in WebKit too. Safari does not repaint an animated
    # clipPath inside <img> (all four lines showed at once, 2026-11-29), so no
    # clip paths: each line is shown only during its own slot (visibility), and
    # a cover painted with the same user-space background steps right across it,
    # one glyph advance at a time. The caret rides the cover's left edge.
    cover_w = max(m500.prefix_widths(t, TAG_SIZE)[-1] for t in TAGLINES) + 12
    cover_steps: list[tuple[float, float]] = []
    for line in lines:
        vvals, vkeys = discrete([(line["start"], "visible"), (line["end"], "hidden")], total, before="hidden", after="hidden")
        typing.append(
            f'<text class="tag" x="{fmt(tag_x)}" y="{TAG_Y}" visibility="hidden">{line["text"]}'
            f'<animate attributeName="visibility" calcMode="discrete" dur="{dur}" repeatCount="indefinite" values="{vvals}" keyTimes="{vkeys}"/>'
            f"</text>"
        )
        cover_steps += [(s_, tag_x + w) for s_, w in line["steps"]]
    # The cover's RIGHT edge is fixed (it must never reach the circuit art), so its
    # width shrinks in step as its left edge moves right.
    right = tag_x + cover_w
    xvals, xkeys = discrete(cover_steps, total, before=tag_x, after=tag_x)
    wvals, wkeys = discrete([(s_, right - x) for s_, x in cover_steps], total, before=cover_w, after=cover_w)
    move = (
        f'<animate attributeName="x" calcMode="discrete" dur="{dur}" repeatCount="indefinite" values="{xvals}" keyTimes="{xkeys}"/>'
        f'<animate attributeName="width" calcMode="discrete" dur="{dur}" repeatCount="indefinite" values="{wvals}" keyTimes="{wkeys}"/>'
    )
    box = f'y="{TAG_Y - TAG_SIZE}" width="{fmt(cover_w)}" height="{TAG_SIZE + 14}"'
    covers.append(f'<rect x="{fmt(tag_x)}" {box} fill="url(#bg)">{move}</rect>')
    covers.append(f'<rect x="{fmt(tag_x)}" {box} fill="url(#dots)" mask="url(#dotfade)">{move}</rect>')
    cvals, ckeys = discrete([(s_, x + 3) for s_, x in cover_steps], total, before=tag_x + 3, after=tag_x + 3)
    covers.append(
        f'<rect class="caret" x="{fmt(tag_x + 3)}" y="{TAG_Y - TAG_SIZE + 6}" width="3" height="{TAG_SIZE + 2}" rx="1">'
        f'<animate attributeName="x" calcMode="discrete" dur="{dur}" repeatCount="indefinite" values="{cvals}" keyTimes="{ckeys}"/>'
        f'<animate attributeName="opacity" calcMode="discrete" dur="1.06s" repeatCount="indefinite" values="1;0" keyTimes="0;0.5"/>'
        f"</rect>"
    )

    # Circuit: static traces and nodes, plus a signal pulse along each trace and a ripple at its node.
    traces = []
    for i, pts in enumerate(TRACES):
        d, length = trace_path(pts), trace_length(pts)
        ex, ey = pts[-1]
        traces.append(f'<path class="trace" d="{d}"/><circle class="node" cx="{ex}" cy="{ey}" r="3.5"/>')
        delay, period, seg = fmt(i * 0.7), fmt(4.2 + (i % 3) * 0.9), 46
        motion.append(
            f'<path class="signal" d="{d}" stroke-dasharray="{seg} {fmt(length + seg)}" stroke-dashoffset="{seg}">'
            f'<animate attributeName="stroke-dashoffset" values="{seg};{fmt(-length)}" dur="{period}s" begin="{delay}s" repeatCount="indefinite"/>'
            f"</path>"
            f'<circle class="pulse" cx="{ex}" cy="{ey}" r="3.5" opacity="0">'
            f'<animate attributeName="r" values="3.5;11;3.5" dur="{period}s" begin="{delay}s" repeatCount="indefinite"/>'
            f'<animate attributeName="opacity" values="0;0.55;0" dur="{period}s" begin="{delay}s" repeatCount="indefinite"/>'
            f"</circle>"
        )

    stack = '"Segoe UI",Helvetica,Arial,sans-serif'
    css = (
        f'@font-face{{font-family:"OutfitB";font-weight:700;src:url(data:font/woff2;base64,{b64(FONTS / "outfit-700.woff2")}) format("woff2")}}'
        f'@font-face{{font-family:"OutfitM";font-weight:500;src:url(data:font/woff2;base64,{b64(FONTS / "outfit-500.woff2")}) format("woff2")}}'
        "text{font-kerning:none;font-variant-ligatures:none;letter-spacing:0}"
        f".name{{font:700 {NAME_SIZE}px OutfitB,{stack};fill:{p['name']}}}"
        f".tag{{font:500 {TAG_SIZE}px OutfitM,{stack};fill:{p['tag']}}}"
        f".prompt{{font:500 {TAG_SIZE}px OutfitM,{stack};fill:{p['prompt']}}}"
        f".caret{{fill:{p['tag']}}}"
        f".trace{{fill:none;stroke:{p['trace']};stroke-width:1.5;opacity:{p['trace_opacity']};stroke-linecap:round;stroke-linejoin:round}}"
        f".node{{fill:{p['node']};opacity:.85}}"
        f".signal{{fill:none;stroke:{p['glow']};stroke-width:2.5;stroke-linecap:round;opacity:.9}}"
        f".pulse{{fill:none;stroke:{p['glow']};stroke-width:1.5}}"
        ".still{display:none}"
        "@media (prefers-reduced-motion:reduce){.anim{display:none}.still{display:inline}}"
    )

    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" role="img" aria-labelledby="t d">
<title id="t">{NAME}</title>
<desc id="d">{NAME}: {", ".join(TAGLINES)}. Generated by tools/build_banner.py.</desc>
<style>{css}</style>
<defs>
<linearGradient id="bg" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="{W}" y2="{H}"><stop offset="0" stop-color="{p['bg0']}"/><stop offset="1" stop-color="{p['bg1']}"/></linearGradient>
<linearGradient id="bar" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="{p['prompt']}"/><stop offset="1" stop-color="{p['glow']}" stop-opacity="0"/></linearGradient>
<pattern id="dots" width="22" height="22" patternUnits="userSpaceOnUse"><circle cx="11" cy="11" r="1.1" fill="{p['trace']}"/></pattern>
<linearGradient id="dotg" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="{W}" y2="0"><stop offset="0.25" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff" stop-opacity="{p['dots']}"/></linearGradient>
<mask id="dotfade"><rect width="{W}" height="{H}" fill="url(#dotg)"/></mask>
</defs>
<rect width="{W}" height="{H}" rx="14" fill="url(#bg)"/>
<rect width="{W}" height="{H}" rx="14" fill="url(#dots)" mask="url(#dotfade)"/>
<g>{"".join(traces)}</g>
<g class="anim">{"".join(motion)}</g>
<text class="name" x="{X0}" y="{NAME_Y}">{NAME}</text>
<rect x="{X0}" y="{NAME_Y + 20}" width="{fmt(min(name_w, 220))}" height="3" rx="1.5" fill="url(#bar)"/>
<text class="prompt" x="{X0}" y="{TAG_Y}">{PROMPT}</text>
<g class="anim">{"".join(typing)}{"".join(covers)}</g>
<g class="still"><text class="tag" x="{fmt(tag_x)}" y="{TAG_Y}">{TAGLINES[0]}</text></g>
</svg>
"""


def main() -> None:
    ap = argparse.ArgumentParser(description="Build the animated profile banner (dark and light).")
    ap.add_argument("--subset-from", type=Path, help="variable Outfit TTF to re-make the WOFF2 subsets from")
    args = ap.parse_args()
    if args.subset_from:
        make_subsets(args.subset_from)
    m500, m700 = Metrics(FONTS / "outfit-500.woff2"), Metrics(FONTS / "outfit-700.woff2")
    total, _ = timeline(m500)
    for theme in PALETTES:
        out = OUT / f"banner-{theme}.svg"
        out.write_text(build(theme, m500, m700), encoding="utf-8")
        print(f"wrote {out.relative_to(ROOT)} ({out.stat().st_size / 1024:.1f} KB, loop {total:.2f} s)")
    print("DONE build_banner: 2 banners")


if __name__ == "__main__":
    main()
