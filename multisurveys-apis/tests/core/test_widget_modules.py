"""The light curve widget's script is split into ES modules with no build step: a broken import kills the whole widget
in the browser, and nothing else in the Python tests loads them. Check the imports between the files on disk."""

import pathlib
import re

STATIC = pathlib.Path(__file__).resolve().parents[2] / "src" / "static"
ENTRY = STATIC / "lightcurve-app.js"
MODULES = sorted((STATIC / "lightcurve").glob("*.js"))

IMPORT = re.compile(r"""^import\s+(?:\{([^}]*)\}\s+from\s+|[\w$]+\s+from\s+)?['"](\.{1,2}/[^'"]+)['"];""", re.M)
EXPORT = re.compile(r"^export\s+(?:async\s+)?(?:function|const|let|class)\s+([\w$]+)", re.M)


def imports(path: pathlib.Path) -> list[tuple[pathlib.Path, list[str]]]:
    """(imported file, named imports) of each relative import in ``path``."""
    found = []
    for names, target in IMPORT.findall(path.read_text()):
        wanted = [n.strip().split(" as ")[0] for n in names.split(",") if n.strip()]
        found.append(((path.parent / target).resolve(), wanted))
    return found


def test_the_widget_has_its_modules():
    assert ENTRY.exists()
    assert MODULES, "src/static/lightcurve/ is empty"


def test_every_relative_import_points_to_a_file_that_exports_what_is_imported():
    for path in [ENTRY, *MODULES]:
        for target, names in imports(path):
            assert target.exists(), f"{path.name} imports {target}, which doesn't exist"
            text = target.read_text()
            exported = set(EXPORT.findall(text))
            exported |= {
                n.strip() for group in re.findall(r"^export\s*\{([^}]*)\}", text, re.M) for n in group.split(",")
            }
            for name in names:
                assert name in exported, f"{path.name} imports {name} from {target.name}, which doesn't export it"


def test_the_entry_imports_every_module_directly():
    """So the browser requests them all at once, instead of finding them one import at a time."""
    imported = {target for target, _ in imports(ENTRY)}
    assert set(MODULES) <= imported, (
        f"not imported by lightcurve-app.js: {sorted(m.name for m in set(MODULES) - imported)}"
    )


def test_modules_import_no_cycles():
    graph = {path: {target for target, _ in imports(path) if target in MODULES} for path in MODULES}
    done, active = set(), []

    def visit(node):
        assert node not in active, "import cycle: " + " → ".join(p.name for p in [*active[active.index(node) :], node])
        if node in done:
            return
        active.append(node)
        for nxt in graph[node]:
            visit(nxt)
        active.pop()
        done.add(node)

    for node in graph:
        visit(node)
