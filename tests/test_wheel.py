"""The built package holds the runtime whole."""

from __future__ import annotations

import subprocess
import zipfile
from pathlib import Path

import pytest

from dop_check import cli

ROOT = Path(__file__).resolve().parent.parent


@pytest.fixture(scope="module")
def names(tmp_path_factory: pytest.TempPathFactory) -> set[str]:
    out = tmp_path_factory.mktemp("wheel")
    subprocess.run(
        ["uv", "build", "--quiet", "--wheel", "--out-dir", str(out)], cwd=ROOT, check=True
    )
    (wheel,) = out.glob("*.whl")
    return set(zipfile.ZipFile(wheel).namelist())


def test_every_file_of_the_runtime_travels(names: set[str]) -> None:
    files = {f"dop_check/runtime/{p.relative_to(cli.RUNTIME)}" for p in cli.RUNTIME.rglob("*.mjs")}
    assert len(files) > 40
    assert files <= names


def test_no_test_and_no_node_module_travels(names: set[str]) -> None:
    assert [n for n in names if "node_modules" in n or n.startswith("tests/")] == []
