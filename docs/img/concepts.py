"""PortPilot's four concepts: one number and one colour each, the same in every figure.

Numbers follow the order things happen: your servers are running, your browser profiles are
set up, an agent asks for one of them, and a run that crashes is kept on record. The same
order as the README's "What it does" bullets.

The list (every server and browser in one place, each with its port) is PortPilot's central
idea, so it takes the product accent: the app's own green (src/renderer/styles-v4.css,
--accent-primary #0b7f58 on the light theme, #4ade9e on dark; the logo's status light is
green too). Grey means anything PortPilot leaves unchanged: your apps, the browser itself,
Claude Code.
"""

from figkit import PALETTE, set_accent

set_accent("#0b7f58")

LIST = {"n": 1, "name": "One list", "colour": PALETTE["accent"]}
BROWSERS = {"n": 2, "name": "Browser per job", "colour": PALETTE["amber"]}
ASK = {"n": 3, "name": "Ask, don't pick", "colour": PALETTE["blue"]}
RECORD = {"n": 4, "name": "On record", "colour": PALETTE["purple"]}
