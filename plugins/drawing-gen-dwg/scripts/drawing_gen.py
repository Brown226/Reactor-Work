"""CLI 入口：把 scripts 目录塞进 sys.path，便于从任意工作目录直接调用。"""

from __future__ import annotations

import sys
from pathlib import Path

_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))

from dgen.cli import main  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(main())