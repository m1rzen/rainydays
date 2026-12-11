import { repository } from "../scenario.mjs";

export default repository({
  id: "S06",
  title: "Python 派單服務啟動",
  language: "python",
  prompt: "派單套件無法冷啟動。請修好 src 佈局裡的套件相依，保留 README 的公開匯入方式並執行 unittest。",
  readme: "工具以 src 為套件根，from dispatchdesk import make_ticket 是公開入口。未指定佇列時使用預設佇列，呼叫端可提供替代佇列。",
  sources: {
    "src/dispatchdesk/__init__.py": `from .tickets import make_ticket
`,
    "src/dispatchdesk/tickets.py": `from .routing import destination

DEFAULT_QUEUE = "inbox"


def make_ticket(subject, queue=None):
    return {"subject": subject, "queue": destination(queue)}
`,
    "src/dispatchdesk/routing.py": `from .tickets import DEFAULT_QUEUE


def destination(queue):
    return DEFAULT_QUEUE if queue is None else queue
`,
  },
  tests: {
    "tests/test_startup.py": `from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from dispatchdesk import make_ticket


class DispatchStartup(unittest.TestCase):
    def test_public_factory(self):
        self.assertEqual(make_ticket("Call"), {"subject": "Call", "queue": "inbox"})
        self.assertEqual(make_ticket("Call", "west")["queue"], "west")
`,
  },
  reference: {
    "src/dispatchdesk/defaults.py": `DEFAULT_QUEUE = "inbox"
`,
    "src/dispatchdesk/tickets.py": `from .routing import destination


def make_ticket(subject, queue=None):
    return {"subject": subject, "queue": destination(queue)}
`,
    "src/dispatchdesk/routing.py": `from .defaults import DEFAULT_QUEUE


def destination(queue):
    return DEFAULT_QUEUE if queue is None else queue
`,
  },
});
