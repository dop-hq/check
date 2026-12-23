"""The documentation holds what it says: links, fields and one sentence per line."""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
RUNTIME = ROOT / "src" / "dop_check" / "runtime"
RULES = (ROOT / "docs" / "rules.md").read_text(encoding="utf-8")
PAGES = [*ROOT.glob("*.md"), *(ROOT / "docs").rglob("*.md")]
_LINK = re.compile(r"\]\((?!https?://)([^)#]*)(?:#([^)]*))?\)")
_FENCE = re.compile(r"^```.*?^```$", re.S | re.M)
_CODE_OR_TARGET = re.compile(r"`[^`]*`|\]\([^)]*\)")
_SECOND_SENTENCE = re.compile(r"[.!?] +[A-Z`]")


def _anchors(text: str) -> set[str]:
    heads = re.findall(r"^#+ (.+)$", _FENCE.sub("", text), re.M)
    return {re.sub(r"[^\w -]", "", head.lower()).replace(" ", "-") for head in heads}


@pytest.mark.parametrize("page", PAGES, ids=lambda p: str(p.relative_to(ROOT)))
def test_links_lead_somewhere(page: Path) -> None:
    text = page.read_text(encoding="utf-8")
    for path, anchor in _LINK.findall(_FENCE.sub("", text)):
        target = (page.parent / path).resolve() if path else page
        assert target.exists(), path
        if anchor:
            assert anchor in _anchors(target.read_text(encoding="utf-8")), f"{path}#{anchor}"


@pytest.mark.parametrize("page", PAGES, ids=lambda p: str(p.relative_to(ROOT)))
def test_prose_has_one_sentence_per_line(page: Path) -> None:
    for line in _FENCE.sub("", page.read_text(encoding="utf-8")).splitlines():
        if not line.startswith(("#", "|", "-")):
            prose = _CODE_OR_TARGET.sub("x", re.sub(r"^\*\*.*?\*\*$", "", line))
            assert not _SECOND_SENTENCE.search(prose), line


@pytest.mark.parametrize("name", ["RunPlan", "PlanPart", "Result", "Settlement"])
def test_the_rules_page_names_every_field(name: str) -> None:
    source = (RUNTIME / "runner" / "run-format.mjs").read_text(encoding="utf-8")
    block = re.search(rf"@typedef \{{object\}} {name}\n(.*?)\*/", source, re.S)
    assert block
    fields = re.findall(r"@property \{.*\} \[?(\w+)\]? - ", block.group(1))
    assert len(fields) > 3
    assert [f for f in fields if f"`{f}`" not in RULES] == []


def test_the_rules_page_names_the_version_of_the_format() -> None:
    source = (RUNTIME / "runner" / "run-format.mjs").read_text(encoding="utf-8")
    found = re.search(r"FORMAT_VERSION = (\d+)", source)
    assert found
    assert f"carries `version`, which is `{found.group(1)}`" in RULES


def test_the_rules_page_names_only_variables_the_runtime_knows() -> None:
    known = "".join(p.read_text(encoding="utf-8") for p in RUNTIME.rglob("*.mjs"))
    named = set(re.findall(r"`(DOP_CHECK_[A-Z_]+)`", RULES))
    assert len(named) > 8
    assert [n for n in named if n not in known] == []


def test_the_example_of_the_config_is_read() -> None:
    example = re.search(r"```json\n(.*?)```", RULES, re.S)
    assert example
    assert set(json.loads(example.group(1))) == {"version", "rules"}


def test_the_package_names_no_project_that_uses_it() -> None:
    tracked = subprocess.run(
        ["git", "ls-files", "--cached", "--others", "--exclude-standard"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
    ).stdout.splitlines()
    own = Path(__file__).name
    texts = {f: (ROOT / f).read_text(encoding="utf-8") for f in tracked if not f.endswith(own)}
    assert [f for f, text in texts.items() if re.search(r"marli", text, re.I)] == []
