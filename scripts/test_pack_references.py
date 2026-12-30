import io
import json
import os
import pathlib
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, str(pathlib.Path(os.environ["DOCS"], "scripts")))

import pack_references as pr
import recipe_graph

OVEN, DOUGH, BREAD, PRESS, CAKE = "bakery:oven", "bakery:dough", "bakery:bread", "tools:press", "tools:cake"
SALT, BRINE = "bakery:salt", "tools:brine"
ITEMS = {OVEN, DOUGH, BREAD, PRESS, CAKE, SALT, BRINE, "minecraft:wheat", "minecraft:iron_ingot"}


def jar(mod: str, items: list[str], recipes: dict[str, str], lang: tuple[str, ...] = ()) -> pr.Jar:
    content = io.BytesIO()
    with zipfile.ZipFile(content, "w") as archive:
        archive.writestr("META-INF/neoforge.mods.toml", f'[[mods]]\nmodId = "{mod}"\n[[dependencies.{mod}]]\nmodId = "minecraft"\n')
        for item in items:
            archive.writestr(f"assets/{mod}/models/item/{item}.json", "{}")
        archive.writestr(f"assets/{mod}/lang/en_us.json", json.dumps({f"item.{mod}.{name}": name for name in lang}))
        for name, made in recipes.items():
            archive.writestr(f"data/{mod}/recipe/{name}.json",
                             json.dumps({"ingredients": [{"item": "minecraft:stick"}], "result": {"id": made}}))
    return pr.read_jar(content.getvalue())


OLD_BAKERY = jar("bakery", ["oven", "dough", "bread"], {"oven": OVEN, "dough": DOUGH, "bread": BREAD})


def change(new_bakery: pr.Jar | None) -> pr.Changes:
    """Bakery leaves the pack, or comes back as another file, here from another site."""
    before = {"curseforge:1:1": pr.Mod("Tools", {}), "curseforge:2:1": pr.Mod("Bakery", {"jar": OLD_BAKERY})}
    after = {"curseforge:1:1": pr.Mod("Tools", {})} | ({"modrinth:abc": pr.Mod("Bakery", {"jar": new_bakery})} if new_bakery else {})
    return pr.compare(before, after, ITEMS, lambda m: m.file["jar"])


def recipe_graph_of_the_dump() -> dict:
    """wheat -> dough -> bread -> cake, bread in the oven, cake in the press. Salt is found in the world."""
    names = sorted(ITEMS)
    index = {name: i for i, name in enumerate(names)}
    slot = lambda name: [index[name], 1, 0]
    return {
        "entries": [[name, 0] for name in names],
        "alts": [[i] for i in range(len(names))],
        "types": [["minecraft:crafting", [], "table"], ["bakery:baking", [index[OVEN]], "table"], ["tools:pressing", [index[PRESS]], "table"]],
        "recipes": [
            [0, [slot("minecraft:iron_ingot")], [slot(OVEN)], "bakery:oven"],
            [0, [slot("minecraft:iron_ingot")], [slot(PRESS)], "tools:press"],
            [0, [slot("minecraft:wheat")], [slot(DOUGH)], "bakery:dough"],
            [1, [slot(DOUGH)], [slot(BREAD)], "bakery:bread"],
            [2, [slot(BREAD)], [slot(CAKE)], "tools:cake"],
            [0, [slot(SALT)], [slot(BRINE)], "tools:brine"],
        ],
        "tags": {},
        "sources": [SALT, "minecraft:wheat", "minecraft:iron_ingot"],
    }


def found(changes: pr.Changes, *references: pr.Reference, graph: dict | None = None, model: dict = pr.NO_GOALS) -> list[str]:
    graph = graph or recipe_graph_of_the_dump()
    before, after = (pr.Reach(recipe_graph, graph, model, c) for c in (pr.Changes(), changes))
    return pr.problems(list(references), ITEMS, changes, before, after)


class PackReferences(unittest.TestCase):
    def test_says_nothing_when_no_mod_changed(self):
        self.assertEqual(found(pr.Changes(), pr.Reference("goal", CAKE), pr.Reference("kit", BREAD)), [])

    def test_names_the_item_and_the_mod_that_was_removed(self):
        self.assertEqual(found(change(None), pr.Reference("kit", BREAD)), ["kit: bakery:bread does not exist, Bakery was removed"])

    def test_names_the_lost_ingredient_of_an_item_of_another_mod(self):
        self.assertEqual(found(change(None), pr.Reference("goal", CAKE)),
                         ["goal: tools:cake can no longer be made, it needs bakery:bread (Bakery was removed)"])

    def test_names_the_lost_ingredient_players_found_in_the_world(self):
        self.assertEqual(found(change(None), pr.Reference("goal", BRINE)),
                         ["goal: tools:brine can no longer be made, it needs bakery:salt (Bakery was removed)"])

    def test_names_an_advancement_of_a_removed_mod(self):
        self.assertEqual(found(change(None), pr.Reference("quest", "bakery:first_loaf", is_item=False)),
                         ["quest: bakery:first_loaf does not exist, Bakery was removed"])

    def test_names_an_item_an_update_dropped(self):
        update = change(jar("bakery", ["oven", "dough"], {"oven": OVEN, "dough": DOUGH}))

        self.assertEqual(found(update, pr.Reference("crate", BREAD)),
                         ["crate: bakery:bread does not exist, Bakery was updated and no longer has it"])

    def test_names_an_item_whose_recipe_an_update_dropped(self):
        update = change(jar("bakery", ["oven", "dough", "bread"], {"oven": OVEN, "dough": DOUGH}))

        self.assertEqual(found(update, pr.Reference("goal", BREAD)), ["goal: bakery:bread can no longer be made, its recipe is gone"])

    def test_names_an_item_whose_lost_recipe_has_a_staged_equivalent(self):
        update = change(jar("bakery", ["oven", "dough", "bread"], {"oven": OVEN, "dough": DOUGH}))
        graph = recipe_graph_of_the_dump()
        equivalent = {"equivalents": ["bakery:bread"], "equivalent_originals": [graph["recipes"][3]]}

        self.assertEqual(found(update, pr.Reference("goal", BREAD), graph=graph | equivalent),
                         ["goal: bakery:bread can no longer be made, its recipe is gone"])

    def test_accepts_a_lost_recipe_that_a_goal_locks_because_the_website_pack_writes_it(self):
        update = change(jar("bakery", ["oven", "dough", "bread"], {"oven": OVEN, "dough": DOUGH}))
        goal = {"key": "bakery/bread", "stage": 1, "requires": [], "unlocks": [{"item": BREAD, "recipes": [{"id": BREAD}]}]}

        self.assertEqual(found(update, pr.Reference("goal", BREAD), model={"milestones": [goal], "stages": []}), [])

    def test_accepts_a_crate_item_that_lost_its_recipe_because_the_crate_gives_it(self):
        update = change(jar("bakery", ["oven", "dough", "bread"], {"oven": OVEN, "dough": DOUGH}))

        self.assertEqual(found(update, pr.Reference("crate", BREAD, is_given=True)), [])

    def test_accepts_a_recipe_an_update_renamed(self):
        update = change(jar("bakery", ["oven", "dough", "bread"], {"oven": OVEN, "dough": DOUGH, "baking/bread": BREAD}))

        self.assertEqual(found(update, pr.Reference("goal", CAKE)), [])

    def test_accepts_an_item_an_update_draws_in_code(self):
        update = change(jar("bakery", ["oven", "dough"], {"oven": OVEN, "dough": DOUGH, "bread": BREAD}, lang=("bread",)))

        self.assertEqual(found(update, pr.Reference("kit", BREAD)), [])

    def test_accepts_an_item_a_new_mod_brings(self):
        changes = pr.compare({}, {"modrinth:def": pr.Mod("Cellar", {})}, ITEMS, lambda _: jar("cellar", ["jam"], {}))

        self.assertEqual(found(changes, pr.Reference("kit", "cellar:jam")), [])

    def test_names_a_misspelt_item(self):
        self.assertEqual(found(pr.Changes(), pr.Reference("kit", "bakery:bred")), ["kit: bakery:bred does not exist in this pack"])

    def test_leaves_out_a_quest_on_a_mod_the_pack_never_had(self):
        self.assertEqual(found(pr.Changes(), pr.Reference("quest", "forest:bow", hidden_without_mod=True)), [])

    def test_leaves_out_a_quest_the_website_hides_in_this_pack(self):
        quests = [{"key": key, "name": {"en": key}, "criteria": {"item": BREAD}} for key in ("shown", "hidden")]
        files = {
            "content/advancement-proofs.json": {"advancements": {}},
            "content/pack-visibility.json": {"packs": {"launcher": {"hidden": {"quests": {"hidden": "why"}}}, "demo-launcher": {"hidden": {}}}},
            "paths/quests.json": {"quests": quests},
            "contracts/catalogue.json": {"contracts": []},
            "crates/crates.json": {"crates": {}},
        }
        with tempfile.TemporaryDirectory() as tmp:
            for name, content in files.items():
                pathlib.Path(tmp, name).parent.mkdir(exist_ok=True)
                pathlib.Path(tmp, name).write_text(json.dumps(content))

            sources = {pack: [ref.source for ref in pr.content_references(pathlib.Path(tmp), pack)] for pack in ("launcher", "demo-launcher")}

        self.assertEqual(sources, {"launcher": ['quest "shown" (shown)'], "demo-launcher": ['quest "shown" (shown)', 'quest "hidden" (hidden)']})

    def test_asks_for_the_lock_of_a_new_file(self):
        mod_list = {"mods": {"curseforge": [{"displayName": "Bakery", "projectId": "1", "fileId": "2"}]}}

        with self.assertRaisesRegex(SystemExit, "Bakery .* run `make locks`"):
            pr.read_mods(mod_list, {"files": {}})


if __name__ == "__main__":
    unittest.main()
