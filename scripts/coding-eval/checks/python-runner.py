"""Load standard-library unittest in isolated mode before exposing project imports."""
import runpy
import sys
import unittest
from pathlib import Path

root = Path(sys.argv[1]).resolve()
mode, target = sys.argv[2:4]
# Keep the interpreter's standard library ahead of repository modules.
sys.path.extend(str(directory) for directory in (root / "src", root) if directory.is_dir())
if mode == "script":
    runpy.run_path(str(root / target), run_name="__main__")
elif mode == "unittest":
    tests = root / target
    sys.path.append(str(tests))
    suite = unittest.defaultTestLoader.discover(str(tests))
    result = unittest.TextTestRunner().run(suite)
    sys.exit(0 if result.testsRun and result.wasSuccessful() else 1)
else:
    raise ValueError(mode)
