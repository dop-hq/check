"""The command `dop check`: it finds Node and hands the call to the runtime."""

from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path
from typing import Annotated

import typer

RUNTIME = Path(__file__).resolve().parent / "runtime"
USAGE_EXIT = 64

HELP = "Run a project's tests, with a digest of the reds, an isolated retry and a run folder."

app = typer.Typer(add_completion=False)


def _burst_bin() -> str | None:
    """The dop-burst installed beside this package, or the one on the path."""
    beside = Path(sys.executable).parent / "dop-burst"
    return str(beside) if beside.is_file() else shutil.which("dop-burst")


@app.command(
    # `dop` reads it from here to mount the command, and fails as a whole without it.
    help=HELP,
    context_settings={
        "ignore_unknown_options": True,
        "allow_interspersed_args": False,
        "help_option_names": [],
    },
)
def check(
    args: Annotated[
        list[str] | None, typer.Argument(metavar="KIND [ARGS]...", show_default=False)
    ] = None,
) -> None:
    """Hand the call to the runtime in this process's place."""
    node = shutil.which("node")
    if node is None:
        typer.echo("dop check: Node.js is not on the PATH", err=True)
        raise typer.Exit(USAGE_EXIT)
    env = dict(os.environ)
    burst = env.get("DOP_BURST_BIN") or _burst_bin()
    if burst:
        env["DOP_BURST_BIN"] = burst
    sys.stdout.flush()
    sys.stderr.flush()
    os.execve(node, [node, str(RUNTIME / "caller" / "main.mjs"), *(args or [])], env)


def main() -> None:
    """The console script `dop-check`."""
    app()
