"""The command `dop check`, from the Python side: Node, dop-burst and the hand-over."""

from __future__ import annotations

import os
import shutil
import stat
import subprocess
import sys
from importlib.metadata import entry_points, version
from pathlib import Path

import pytest

from dop_check import cli

COMMAND = Path(sys.executable).parent / "dop-check"


def _script(path: Path, text: str) -> Path:
    path.write_text(f"#!/bin/sh\n{text}\n", encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    return path


def _call(*args: str, cwd: Path, **env: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [str(COMMAND), *args],
        cwd=cwd,
        env={"PATH": os.environ["PATH"], "HOME": str(cwd), **env},
        capture_output=True,
        text=True,
        timeout=60,
    )


def test_the_version_is_one_for_python_and_the_runtime(tmp_path: Path) -> None:
    done = _call("--version", cwd=tmp_path)
    assert (done.returncode, done.stdout) == (0, f"dop-check {version('dop-check')}\n")


def test_the_command_mounts_as_dop_check() -> None:
    (entry,) = [e for e in entry_points(group="dop.commands") if e.name == "check"]
    assert entry.load() is cli.app
    (command,) = cli.app.registered_commands
    assert command.help == cli.HELP


def test_every_word_and_the_exit_code_pass_unchanged(tmp_path: Path) -> None:
    _script(tmp_path / "node", 'shift; printf "%s|" "$@"; exit 79')
    done = _call("test", "a b", "--log", "--help", "--", "-t", "", cwd=tmp_path, PATH=str(tmp_path))
    assert (done.returncode, done.stdout) == (79, "test|a b|--log|--help|--|-t||")


def test_a_machine_without_node_is_told_so(tmp_path: Path) -> None:
    done = _call("test", cwd=tmp_path, PATH=str(tmp_path))
    assert done.returncode == cli.USAGE_EXIT
    assert "Node.js is not on the PATH" in done.stderr


def test_the_runtime_gets_the_dop_burst_on_the_path_unless_one_is_named(tmp_path: Path) -> None:
    if (Path(sys.executable).parent / "dop-burst").is_file():
        pytest.skip("a dop-burst lies beside this package")
    burst = _script(tmp_path / "dop-burst", "exit 0")
    _script(tmp_path / "node", 'printf "%s" "$DOP_BURST_BIN"')
    assert _call("test", cwd=tmp_path, PATH=str(tmp_path)).stdout == str(burst)
    named = _call("test", cwd=tmp_path, PATH=str(tmp_path), DOP_BURST_BIN="/own/dop-burst")
    assert named.stdout == "/own/dop-burst"


@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node.js")
def test_a_folder_without_a_project_runs_nothing(tmp_path: Path) -> None:
    done = _call("test", cwd=tmp_path)
    assert done.returncode == 78
    assert "nothing ran" in done.stderr
