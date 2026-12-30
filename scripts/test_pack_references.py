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


def recipe(id_: str, needs: str, makes: str) -> dict:
    json_ = {"type": "minecraft:crafting_shapeless", "ingredients": [{"item": needs}], "result": {"id": makes, "count": 1}}
    return {"id": id_, "type": "minecraft:crafting", "serializer": json_["type"], "ingredients": [[needs]],
            "result": {"item": makes, "count": 1}, "json": json_}


def jar(mod: str, items: list[str], recipes: dict[str, str], lang: tuple[str, ...] = (), needs: str = "minecraft:wheat", conditions: tuple = ()) -> pr.Jar:
    content = io.BytesIO()
    with zipfile.ZipFile(content, "w") as archive:
        archive.writestr("META-INF/neoforge.mods.toml", f'[[mods]]\nmodId = "{mod}"\n[[dependencies.{mod}]]\nmodId = "minecraft"\n')
        for item in items:
            archive.writestr(f"assets/{mod}/models/item/{item}.json", "{}")
        archive.writestr(f"assets/{mod}/lang/en_us.json", json.dumps({f"item.{mod}.{name}": name for name in lang}))
        for name, made in recipes.items():
            archive.writestr(f"data/{mod}/recipe/{name}.json",
                             json.dumps(recipe("", needs, made)["json"] | ({"neoforge:conditions": conditions} if conditions else {})))
    return pr.read_jar(content.getvalue())


OLD_BAKERY = jar("bakery", ["oven", "dough", "bread"], {"oven": OVEN, "dough": DOUGH, "bread": BREAD})


def change(new_bakery: pr.Jar | None) -> pr.Changes:
    """Bakery leaves the pack, or comes back as another file, here from another site."""
    before = {"curseforge:1:1": pr.Mod("Tools", {}), "curseforge:2:1": pr.Mod("Bakery", {"jar": OLD_BAKERY})}
    after = {"curseforge:1:1": pr.Mod("Tools", {})} | ({"modrinth:abc": pr.Mod("Bakery", {"jar": new_bakery})} if new_bakery else {})
    return pr.compare(before, after, ITEMS, lambda m: m.file["jar"])


def compact(overrides: pathlib.Path | None = None) -> dict:
    """wheat -> dough -> bread -> cake. Salt is found in the world."""
    rows = [recipe(OVEN, "minecraft:iron_ingot", OVEN), recipe(PRESS, "minecraft:iron_ingot", PRESS),
            recipe(DOUGH, "minecraft:wheat", DOUGH), recipe(BREAD, DOUGH, BREAD), recipe(CAKE, BREAD, CAKE), recipe(BRINE, SALT, BRINE)]
    with tempfile.TemporaryDirectory() as tmp:
        dump = pathlib.Path(tmp)
        (dump / "recipes.jsonl").write_text("\n".join(map(json.dumps, rows)))
        (dump / "items.jsonl").write_text("\n".join(json.dumps({"id": item}) for item in sorted(ITEMS | {"minecraft:crafting_table"})))
        (dump / "tags.json").write_text("{}")
        return recipe_graph.compact(dump, overrides) | {"sources": [SALT, "minecraft:crafting_table", "minecraft:wheat", "minecraft:iron_ingot"]}


def check(changes: pr.Changes, *references: pr.Reference, graph: dict | None = None, model: dict = pr.NO_GOALS) -> tuple[list[str], list[str]]:
    graph = graph or compact()
    after = pr.with_new_recipes(graph, changes, {"minecraft", "tools"}, compact)
    return pr.verdict(recipe_graph, graph, after, model, list(references), ITEMS, changes)


def found(changes: pr.Changes, *references: pr.Reference, **options) -> list[str]:
    return check(changes, *references, **options)[0]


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
        graph = compact()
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

    def bread_only_from(self, needs: str, *conditions: dict) -> tuple[list[str], list[str]]:
        new = jar("bakery", ["oven", "dough", "bread"], {"toast": BREAD}, needs=needs, conditions=conditions)
        return check(change(new), pr.Reference("goal", BREAD))

    def test_names_an_item_whose_new_recipe_needs_the_item_itself(self):
        self.assertEqual(self.bread_only_from(CAKE), (["goal: bakery:bread can no longer be made, its recipe is gone"], []))

    def test_names_an_item_whose_new_recipe_waits_for_an_absent_mod(self):
        failures, _ = self.bread_only_from("minecraft:wheat", {"type": "neoforge:mod_loaded", "modid": "forest"})

        self.assertEqual(failures, ["goal: bakery:bread can no longer be made, its recipe is gone"])

    def test_only_warns_when_it_cannot_read_the_new_recipe(self):
        warning = ["goal: bakery:bread can no longer be made, its recipe is gone"]

        self.assertEqual(self.bread_only_from("bakery:new_flour"), ([], warning))
        self.assertEqual(self.bread_only_from("minecraft:wheat", {"type": "neoforge:tag_empty", "tag": "c:x"}), ([], warning))

    def test_only_warns_when_almost_unified_may_replace_the_lost_item(self):
        """The dump shows Bakery's bread as the result of a recipe of Tools."""
        graph = compact()
        next(row for row in graph["recipes"] if row[3] == PRESS)[2] = next(row for row in graph["recipes"] if row[3] == BREAD)[2]
        lost = "goal: tools:cake can no longer be made, it needs bakery:bread (Bakery was removed)"
        for mods, expected in (({"tools"}, ([lost], [])), ({"tools", "almostunified"}, ([], [lost]))):
            changes = change(None)
            pr.allow_for_twins(graph, changes, mods)

            self.assertEqual(pr.verdict(recipe_graph, graph, graph, pr.NO_GOALS, [pr.Reference("goal", CAKE)], ITEMS, changes), expected)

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
