#!/usr/bin/env python3
"""Names the goals, quests, contracts, kits and crates that point at an item a mod change took away. Stdlib only.

  python3 scripts/pack_references.py --docs ../docs --website ../Arffornia_Website [--pack demo|full] [--goals model.json]

Starts from the recipe dump committed in Arffornia/docs, compares the mod list of that day with config/<kind>/ here, and
reads the jars of the mods that changed. The recipe rules are those of the docs' recipe_graph.py. No game, no secret.

Not seen before the next dump: a recipe an upgraded mod keeps under the same name with other ingredients, an item a mod
builds in code, the recipes KubeJS changes, and what the Arffornia mod itself changes (a GitHub release, not locked).
Exit code 1 when something points at a lost item, or when the check could not run: the message says which.
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import os
import pathlib
import re
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import zipfile
from collections.abc import Iterator
from dataclasses import dataclass, field

ROOT = pathlib.Path(__file__).resolve().parents[1]
MODEL_DIR = "docs/specs/017-progression-model"
NO_GOALS = {"milestones": [], "stages": []}
ITEM_ID = re.compile(r"[a-z0-9_.-]+:[a-z0-9_./-]+")


@dataclass(frozen=True)
class PackSource:
    kind: str
    # The pack's name in the website's pack-visibility.json.
    site_pack: str
    dump: str
    # The commit whose config/<kind>/ the dumped server ran. Change it together with `dump`.
    dumped_at: str
    # The full pack has no published goals, only a generated proposal.
    goals: str | None


PACKS = {
    "demo": PackSource("demo-server", "demo-launcher", "scripts/fixtures/demo-2026-12-22/demo.tar.xz",
                       "b5decc64dec74944eab471c2b8bfa127d8f5e886", "slice-2026-12.json"),
    "full": PackSource("server", "launcher", "scripts/fixtures/pack-2026-12-22/nopack.tar.xz",
                       "b5decc64dec74944eab471c2b8bfa127d8f5e886", None),
}


@dataclass(frozen=True)
class Mod:
    name: str
    file: dict


@dataclass
class Jar:
    mods: set[str] = field(default_factory=set)
    items: set[str] = field(default_factory=set)
    named: set[str] = field(default_factory=set)
    recipes: dict[str, set[str]] = field(default_factory=dict)


@dataclass
class Changes:
    """What the mod changes since the dump take away and bring."""
    summary: list[str] = field(default_factory=list)
    gone_mods: dict[str, str] = field(default_factory=dict)
    gone_items: dict[str, str] = field(default_factory=dict)
    gone_recipes: set[str] = field(default_factory=set)
    new_items: set[str] = field(default_factory=set)
    newly_made: set[str] = field(default_factory=set)


@dataclass(frozen=True)
class Reference:
    source: str
    id: str
    is_item: bool = True
    # The website hides a quest about a mod the pack does not have; a goal, a kit or a crate has no such filter.
    hidden_without_mod: bool = False
    # A kit or a crate hands the item over, so it needs no recipe.
    is_given: bool = False
    # A goal must be craftable. A quest may ask for an item only found in the world, which the dump does not show.
    must_be_made: bool = False


def read_mods(mod_list: dict, lock: dict) -> dict[str, Mod]:
    """Lock key -> mod. GitHub releases are not locked, so they are left out."""
    mods = {}
    for source, id_of in (("curseforge", lambda m: f"{m['projectId']}:{m['fileId']}"), ("modrinth", lambda m: m["versionId"])):
        for entry in mod_list["mods"].get(source) or []:
            key = f"{source}:{id_of(entry)}"
            if key not in lock["files"]:
                raise SystemExit(f"{entry['displayName']} ({key}) is not in modList.lock.json: run `make locks`")
            mods[key] = Mod(entry["displayName"], lock["files"][key])
    return mods


def mods_at(commit: str, kind: str) -> dict[str, Mod]:
    def show(name: str) -> dict:
        shown = subprocess.run(["git", "-C", str(ROOT), "show", f"{commit}:config/{kind}/{name}"], capture_output=True, text=True)
        if shown.returncode:
            raise SystemExit(f"cannot read the mod list of the dump, fetch the whole history: {shown.stderr.strip()}")
        return json.loads(shown.stdout)
    return read_mods(show("modList.json"), show("modList.lock.json"))


def download(file: dict) -> bytes:
    try:
        with urllib.request.urlopen(file["url"], timeout=60) as response:
            content = response.read()
    except OSError as error:
        raise SystemExit(f"cannot download {file['url']} ({error}): run the check again") from error
    if hashlib.new(file["hashType"], content).hexdigest() != file["hash"]:
        raise SystemExit(f"{file['url']}: the hash is not the one of modList.lock.json")
    return content


def outputs(node: object, is_output: bool = False) -> set[str]:
    if isinstance(node, dict):
        return {x for key, child in node.items() for x in outputs(child, is_output or bool(re.search("result|output", key)))}
    if isinstance(node, list):
        return {x for child in node for x in outputs(child, is_output)}
    return {node} if is_output and isinstance(node, str) and ITEM_ID.fullmatch(node) else set()


def read_jar(content: bytes) -> Jar:
    jar = Jar()
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        for name in archive.namelist():
            if name == "META-INF/neoforge.mods.toml":
                blocks = re.split(r"(?m)^\s*\[\[", archive.read(name).decode("utf-8"))
                jar.mods |= {m[1] for b in blocks if b.startswith("mods]]") and (m := re.search(r"""(?m)^\s*modId\s*=\s*["']([^"']+)""", b))}
            elif model := re.fullmatch(r"assets/([^/]+)/models/item/(.+)\.json", name):
                jar.items.add(f"{model[1]}:{model[2]}")
            elif re.fullmatch(r"assets/[^/]+/lang/en_us\.json", name):
                keys = re.findall(r'"(?:item|block)\.([a-z0-9_-]+)\.([a-z0-9_./-]+)"\s*:', archive.read(name).decode("utf-8"))
                jar.named |= {f"{namespace}:{path}" for namespace, path in keys}
            elif recipe := re.fullmatch(r"data/([^/]+)/recipe/(.+)\.json", name):
                try:
                    made = outputs(json.loads(archive.read(name)))
                except ValueError:
                    # The game reads JSON more loosely. Without its result the recipe saves no item: a false alarm at worst.
                    made = set()
                jar.recipes[f"{recipe[1]}:{recipe[2]}"] = made
    return jar


def compare(before: dict[str, Mod], after: dict[str, Mod], items: set[str], fetch=lambda mod: read_jar(download(mod.file))) -> Changes:
    changes = Changes()
    added = {key: fetch(after[key]) for key in sorted(after.keys() - before.keys())}
    for key in sorted(before.keys() - after.keys()):
        old, old_jar = before[key], fetch(before[key])
        # The mod id says it is the same mod, also when it now comes from another site.
        new_key = next((k for k, jar in added.items() if jar.mods & old_jar.mods), None)
        new_jar = added.pop(new_key) if new_key else Jar()
        if new_key:
            changes.summary.append(f"updated {old.name}")
            why = f"{old.name} was updated and no longer has it"
            lost = items & (old_jar.items - new_jar.items - new_jar.named)
        else:
            changes.summary.append(f"removed {old.name}")
            why = f"{old.name} was removed"
            changes.gone_mods.update(dict.fromkeys(old_jar.mods, why))
            lost = {item for item in items if item.split(":")[0] in old_jar.mods}
        changes.gone_items.update(dict.fromkeys(lost, why))
        changes.gone_recipes |= old_jar.recipes.keys() - new_jar.recipes.keys()
        bring(changes, new_jar, old_jar)
    for key, new_jar in added.items():
        changes.summary.append(f"added {after[key].name}")
        bring(changes, new_jar, Jar())
    return changes


def bring(changes: Changes, new_jar: Jar, old_jar: Jar) -> None:
    changes.new_items |= new_jar.items - old_jar.items
    changes.newly_made |= {x for id_, made in new_jar.recipes.items() if id_ not in old_jar.recipes for x in made}


def without(graph: dict, model: dict, changes: Changes) -> dict:
    """The recipe graph of the dump, less the recipes the mod changes took away."""
    gone = {i for i, entry in enumerate(graph["entries"]) if entry[0] in changes.gone_items}

    # The website pack writes these in full, so they outlive the mod's own file.
    locked = {recipe["id"] for goal in model["milestones"] for unlock in goal["unlocks"] for recipe in unlock.get("recipes") or []}

    def stays(row: list) -> bool:
        type_, _, made, id_ = row
        namespaces = {id_.split(":")[0], graph["types"][type_][0].split(":")[0]}
        return ((id_ in locked or id_ not in changes.gone_recipes and not namespaces & changes.gone_mods.keys())
                and not any(set(graph["alts"][slot[0]]) <= gone for slot in made))

    return graph | {part: [row for row in graph.get(part, []) if stays(row)] for part in ("recipes", "equivalent_originals")}


class Reach:
    """What a player with every goal done can get."""

    def __init__(self, rg, graph: dict, model: dict, changes: Changes):
        self.pack = rg.Pack(without(graph, model, changes), model, unwrapped_equivalents=False)
        self.item_kind = rg.ITEM
        ids = self.pack.ids
        found = [i for i in self.pack.world if ids[i] not in changes.gone_items and ids[i].split(":")[0] not in changes.gone_mods]
        made = [self.pack.index[(rg.ITEM, x)] for x in changes.newly_made if (rg.ITEM, x) in self.pack.index]
        self.pack.world = found + made
        self.changes = changes
        self.available = self.pack.reach(self.pack.everything)

    def has(self, item: str) -> bool:
        """An item the dump does not know is given the benefit of the doubt."""
        i = self.pack.index.get((self.item_kind, item))
        return i is None or bool(self.available[i])

    def lacks(self, item: str) -> str:
        """The items whose loss puts `item` out of reach."""
        found = self.pack.blockers(self.pack.index[(self.item_kind, item)], self.available, self.pack.everything)
        names = [self.pack.ids[i] for i in found if self.pack.ids[i] != item]
        return ", ".join(f"{x} ({self.changes.gone_items[x]})" if x in self.changes.gone_items else x for x in names[:3])


def goal_references(model: dict) -> Iterator[Reference]:
    for stage in model["stages"]:
        for asked in stage.get("module") or []:
            yield Reference(f"stage {stage['number']} module", asked["item"], must_be_made=True)
    for goal in model["milestones"]:
        name = f"goal \"{goal['title']['en']}\" ({goal['key']})" if goal.get("title") else f"goal {goal['key']}"
        for asked in (goal.get("validation") or {}).get("items") or []:
            yield Reference(f"{name}, to deliver", asked["item"], must_be_made=True)
        for unlock in goal["unlocks"]:
            yield Reference(f"{name}, unlocked", unlock["item"], must_be_made=True)


def criteria_references(source: str, criteria: dict, proofs: dict) -> Iterator[Reference]:
    for key in ("item", "block", "multiblock"):
        if key in criteria:
            yield Reference(source, criteria[key], hidden_without_mod=True)
    for key in ("advancement", "entity", "tag", "block_prefix"):
        if key in criteria:
            yield Reference(source, criteria[key], is_item=False)
    for item in proofs.get(criteria.get("advancement"), {}).get("needs", []):
        yield Reference(source, item, hidden_without_mod=True)


def content_references(resources: pathlib.Path, site_pack: str) -> Iterator[Reference]:
    def read(name: str) -> dict:
        return json.loads((resources / name).read_text(encoding="utf-8"))

    proofs = read("content/advancement-proofs.json")["advancements"]
    hidden = read("content/pack-visibility.json")["packs"][site_pack]["hidden"].get("quests", {})
    for kind, entries in (("quest", read("paths/quests.json")["quests"]), ("contract", read("contracts/catalogue.json")["contracts"])):
        for entry in entries:
            if entry.get("status", "published") == "published" and entry["key"] not in hidden:
                yield from criteria_references(f"{kind} \"{entry['name']['en']}\" ({entry['key']})", entry["criteria"], proofs)
    for file in sorted((resources / "kits").glob("*.json")):
        kit = json.loads(file.read_text(encoding="utf-8"))
        for content in kit["contents"]:
            if content["type"] == "item":
                yield Reference(f"kit \"{kit['label']['en']}\" ({kit['id']})", content["item"], is_given=True)
    for id_, crate in read("crates/crates.json")["crates"].items():
        for loot in crate["loot"]:
            yield Reference(f"crate {id_}", loot["item"], is_given=True)


def problems(references: list[Reference], items: set[str], changes: Changes, before: Reach, after: Reach) -> list[str]:
    namespaces = {item.split(":")[0] for item in items}
    found = []
    for ref in references:
        namespace = ref.id.split(":")[0]
        if not ref.is_item:
            if namespace in changes.gone_mods:
                found.append(f"{ref.source}: {ref.id} does not exist, {changes.gone_mods[namespace]}")
        elif ref.id in changes.gone_items:
            found.append(f"{ref.source}: {ref.id} does not exist, {changes.gone_items[ref.id]}")
        elif ref.id not in items | changes.new_items:
            if namespace in namespaces or not ref.hidden_without_mod:
                found.append(f"{ref.source}: {ref.id} does not exist in this pack")
        elif ref.is_given:
            continue
        elif before.has(ref.id) and not after.has(ref.id):
            lacks = after.lacks(ref.id)
            found.append(f"{ref.source}: {ref.id} can no longer be made" + (f", it needs {lacks}" if lacks else ", its recipe is gone"))
        elif ref.must_be_made and not after.has(ref.id):
            found.append(f"{ref.source}: {ref.id} cannot be made in this pack")
    return list(dict.fromkeys(found))


def read_dump(docs: pathlib.Path, source: PackSource, work: pathlib.Path) -> tuple[dict, dict, set[str]]:
    """The recipe graph, the goals and the items of the dump, made by the docs' own scripts."""
    archive, model_dir = docs / source.dump, docs / MODEL_DIR
    if not archive.exists():
        raise SystemExit(f"{archive} is missing. If the docs took a new dump, change `dump` and `dumped_at` in {__file__}")
    with tarfile.open(archive) as tar:
        tar.extractall(work / "dump", filter="data")

    def run(script: str, *args: object) -> None:
        done = subprocess.run([sys.executable, "-B", str(docs / "scripts" / script), *map(str, args)], capture_output=True, text=True)
        if done.returncode:
            raise SystemExit(f"{script} of the docs failed:\n{done.stdout}{done.stderr}")

    run("recipe_graph.py", "compact", work / "dump", "-o", work / "graph.json", "--equivalents", model_dir / "staged-equivalents.json")
    model = NO_GOALS
    if source.goals:
        run("progression_gen.py", work / "graph.json", "-o", work / "model.json", "--pin", model_dir / source.goals,
            "--tags", model_dir / "mod-tags.json", "--tutorial", model_dir / "stage1-tutorial.json")
        model = json.loads((work / "model.json").read_text())
    with open(work / "dump" / "items.jsonl", encoding="utf-8") as lines:
        items = {json.loads(line)["id"] for line in lines}
    return json.loads((work / "graph.json").read_text()), model, items


def check_pack(name: str, args: argparse.Namespace, rg) -> list[str]:
    source = PACKS[name]
    with tempfile.TemporaryDirectory() as tmp:
        graph, model, items = read_dump(args.docs, source, pathlib.Path(tmp))
    if args.goals:
        model = json.loads(args.goals.read_text(encoding="utf-8"))
    resources = args.website / "resources"
    world = json.loads((resources / "content/world-sources.json").read_text(encoding="utf-8"))["items"]
    graph["sources"] += list(world)
    # The registry can be newer than the dump, which has the recipes.
    registry = json.loads(gzip.decompress((ROOT / "packs" / f"{name}.registry.json.gz").read_bytes()))
    items |= set(registry["items"])

    config = ROOT / "config" / source.kind
    now = read_mods(json.loads((config / "modList.json").read_text()), json.loads((config / "modList.lock.json").read_text()))
    changes = compare(mods_at(source.dumped_at, source.kind), now, items)
    references = [*goal_references(model), *content_references(resources, source.site_pack)]
    found = problems(references, items, changes, Reach(rg, graph, model, Changes()), Reach(rg, graph, model, changes))
    goals = f"{len(model['milestones'])} goals" if model["milestones"] else "no goals (none is published for it)"
    print(f"{name} pack: {goals}, {len(references)} item references; since the dump: {', '.join(changes.summary) or 'same mods'}. "
          f"{len(found)} problems.")
    return found


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--docs", type=pathlib.Path, required=True, help="checkout of Arffornia/docs")
    parser.add_argument("--website", type=pathlib.Path, required=True, help="checkout of Arffornia/Arffornia_Website")
    parser.add_argument("--pack", choices=PACKS, action="append", help="default: every pack")
    parser.add_argument("--goals", type=pathlib.Path, help="a progression model to check instead of the pinned goals")
    args = parser.parse_args(argv)
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(args.docs / "scripts"))
    import recipe_graph

    failed = False
    for name in args.pack or PACKS:
        for problem in check_pack(name, args, recipe_graph):
            failed = True
            print(f"::error title={name} pack::{problem}" if os.environ.get("GITHUB_ACTIONS") else f"  {problem}")
    return int(failed)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
