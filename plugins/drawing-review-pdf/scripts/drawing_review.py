"""drawing-review-pdf 插件入口。

用法示例：
    python scripts/drawing_review.py run \
        --excel "清单.xlsx" --pdf-dir "PDF文件夹" --out "输出目录"
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from drw.cli import main  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(main())
