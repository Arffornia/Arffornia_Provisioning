import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { PackCheck, Problem } from "../src/packCheck";
import { listProfiles, ModList, modProjects, profileKind } from "../src/packProfile";
import { buildRegistry, missingItemsInLog, modIds, readRegistry, writeRegistry } from "../src/packRegistry";

const ROOT = path.join(__dirname, "..");
const CONFIG = path.join(ROOT, "config");

const registry = {
    schema: 1,
    projects: [],
    mods: ["ftbchunks"],
    items: ["minecraft:iron_ingot", "minecraft:wheat", "create:brass_ingot"],
    itemTags: ["c:ingots/iron"],
};

function problemsOf(files: Record<string, string>): Problem[] {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pack-check-"));
    try {
        for (const [file, content] of Object.entries(files)) {
            fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
            fs.writeFileSync(path.join(dir, file), content);
        }
        const check = new PackCheck(registry);
        check.checkStorage(dir);
        return check.problems;
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

const refs = (files: Record<string, string>) => problemsOf(files).map((p) => `${p.kind} ${p.ref}`);
const recipe = (json: object) => ({ "kubejs/data/create/recipe/mixing/x.json": JSON.stringify(json) });
const script = (body: string) => ({ "kubejs/server_scripts/x.js": body });

describe("PackCheck on recipe files", () => {
    it.each([
        ["Create results", { type: "create:mixing", results: [{ item: { id: "railcraft:brass_ingot" } }] }],
        ["a plain result string", { type: "x:y", result: "railcraft:brass_ingot" }],
        ["a nested secondary output", { type: "x:y", secondaries: [{ output: { item: "railcraft:brass_ingot" } }] }],
        ["Immersive Engineering results", { type: "x:y", result: { basePredicate: { item: "railcraft:brass_ingot" }, count: 2 } }],
        ["one bad result after a good one", { type: "x:y", results: [{ id: "create:brass_ingot" }, { id: "railcraft:brass_ingot" }] }],
    ])("reports an output of an absent mod in %s", (_name, json) => {
        expect(refs(recipe(json))).toEqual(["output railcraft:brass_ingot"]);
    });

    it("reports an ingredient tag that holds no item", () => {
        expect(refs(recipe({ type: "x:y", ingredients: [{ tag: "chipped:andesite" }], result: { id: "minecraft:wheat" } })))
            .toEqual(["tag #chipped:andesite"]);
    });

    it("reports an ingredient item that does not exist", () => {
        expect(refs(recipe({ type: "x:y", ingredient: { item: "railcraft:zinc_raw" }, result: { id: "minecraft:wheat" } })))
            .toEqual(["input railcraft:zinc_raw"]);
    });

    it.each([
        ["an id object", { transitional_item: { id: "railcraft:zinc_raw" } }],
        ["a plain string", { input: { items: "railcraft:zinc_raw" } }],
    ])("reports a needed item written as %s", (_name, json) => {
        expect(refs(recipe({ type: "x:y", ...json }))).toEqual(["input railcraft:zinc_raw"]);
    });

    it("accepts a fluid output, which is not an item", () => {
        expect(refs(recipe({ type: "create:mixing", results: [{ id: "minecraft:lava", amount: 1000 }] }))).toEqual([]);
    });

    it("accepts the colour type of an Ars Nouveau tome, which is not an item", () => {
        expect(refs(recipe({ type: "ars_nouveau:caster_tome", color: { id: "ars_nouveau:constant", r: 1 } }))).toEqual([]);
    });

    it("skips a recipe whose mod condition does not hold", () => {
        expect(refs(recipe({
            "neoforge:conditions": [{ type: "neoforge:mod_loaded", modid: "railcraft" }],
            type: "x:y", result: { id: "railcraft:brass_ingot" },
        }))).toEqual([]);
    });
});

describe("PackCheck on loot tables", () => {
    it("reports an absent item nested in alternatives", () => {
        const table = { pools: [{ entries: [{ type: "minecraft:alternatives", children: [{ type: "minecraft:item", name: "railcraft:zinc_raw" }] }] }] };

        expect(refs({ "kubejs/data/create/loot_table/blocks/zinc_ore.json": JSON.stringify(table) })).toEqual(["output railcraft:zinc_raw"]);
    });
});

describe("PackCheck on KubeJS scripts", () => {
    it.each([
        ["event.custom", `event.custom({ type: "x:y", results: [{ id: "railcraft:" + "brass_ingot" }] }).id("a:b")`],
        ["event.shapeless", `event.shapeless(Item.of("railcraft:brass_ingot", 4), ["minecraft:wheat"]).id("a:b")`],
        ["event.shaped", `event.shaped("railcraft:brass_ingot", ["A"], { A: "#c:ingots/iron" })`],
        ["event.smelting", `event.smelting("railcraft:brass_ingot", "minecraft:wheat")`],
        ["event.stonecutting", `event.stonecutting("railcraft:brass_ingot", "minecraft:wheat")`],
        ["event.replaceOutput", `event.replaceOutput({ id: "a:b" }, "minecraft:wheat", "railcraft:brass_ingot")`],
    ])("reports an absent output given to %s", (_name, call) => {
        expect(refs(script(`ServerEvents.recipes((event) => { ${call}; });`))).toEqual(["output railcraft:brass_ingot"]);
    });

    it("follows a mod guard", () => {
        const body = `let loaded = Platform.isLoaded("railcraft");
ServerEvents.recipes((event) => { if (loaded) event.smelting("railcraft:brass_ingot", "minecraft:wheat"); });`;

        expect(refs(script(body))).toEqual([]);
    });

    it("follows a guard on a mod that has no item", () => {
        const body = `ServerEvents.recipes((event) => { if (Platform.isLoaded("ftbchunks")) event.smelting("railcraft:brass_ingot", "minecraft:wheat"); });`;

        expect(refs(script(body))).toEqual(["output railcraft:brass_ingot"]);
    });

    it("reports the item a crafting grid would hand back", () => {
        const body = `ServerEvents.recipes((event) => { event.shapeless("minecraft:wheat", ["minecraft:wheat"]).replaceIngredient("minecraft:wheat", "railcraft:crowbar").id("a:b"); });`;

        expect(refs(script(body))).toEqual(["input railcraft:crowbar"]);
    });

    it("reports a recipe method it cannot check instead of passing", () => {
        expect(problemsOf(script(`ServerEvents.recipes((event) => { event.unknownMethod("a:b"); });`)).map((p) => p.kind)).toEqual(["script"]);
    });
});

describe("PackCheck on essentials kits", () => {
    it("reports a kit item that does not exist", () => {
        expect(refs({ "world/ftbessentials/data.snbt": `{ kits: { A: { items: [{ count: 1, id: "railcraft:crowbar" }] } } }` }))
            .toEqual(["output railcraft:crowbar"]);
    });
});

describe("PackCheck on the recipes of a booted server", () => {
    it("reports a result tag that holds no item, and ignores the ingredients", () => {
        const check = new PackCheck(registry);

        check.checkDump([{ id: "a:b", json: { type: "x:y", ingredient: { item: "zzz:absent" }, result: { tag: "c:gems/apatite" } } }]);

        expect(check.problems).toEqual([{ where: "a:b", kind: "output", ref: "#c:gems/apatite" }]);
    });
});

describe("PackCheck on recipe conditions", () => {
    const loaded = { type: "neoforge:mod_loaded", modid: "create" };
    const absent = { type: "neoforge:mod_loaded", modid: "railcraft" };
    it.each([
        [{ type: "neoforge:not", value: absent }, true],
        [{ type: "neoforge:not", value: loaded }, false],
        [{ type: "neoforge:and", values: [loaded, absent] }, false],
        [{ type: "neoforge:or", values: [loaded, absent] }, true],
        [{ type: "neoforge:tag_empty", tag: "c:ingots/iron" }, false],
        [{ type: "neoforge:tag_empty", tag: "c:ingots/tin" }, true],
        [{ type: "neoforge:item_exists", item: "minecraft:wheat" }, true],
        [{ type: "neoforge:false" }, false],
    ])("%j decides whether the recipe is checked: %s", (condition, isChecked) => {
        const found = refs(recipe({ "neoforge:conditions": [condition], type: "x:y", result: { id: "railcraft:brass_ingot" } }));

        expect(found.length > 0).toBe(isChecked);
    });
});

describe("registry of a booted server", () => {
    it("comes back from disk as it was built from the dump", () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pack-registry-"));
        try {
            fs.writeFileSync(path.join(dir, "items.jsonl"), `{"id":"b:y"}\n{"id":"a:x"}\n`);
            fs.writeFileSync(path.join(dir, "tags.json"), JSON.stringify({ "c:full": ["a:x"], "c:empty": [] }));

            writeRegistry(dir, "demo", buildRegistry(dir, { mods: { curseforge: [{ displayName: "A", projectId: "1", fileId: "2" }] } }, ["b", "a"]));

            expect(readRegistry(dir, "demo")).toEqual({ schema: 1, projects: ["curseforge:1"], mods: ["a", "b"], items: ["a:x", "b:y"], itemTags: ["c:full"] });
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it("reads every mod id of a jar and none of its dependencies", () => {
        const toml = `modLoader="javafml"
[[mods]]
modId="create" #mandatory
[[mods]]
  modId = 'ponder'
[[dependencies.create]]
modId="flywheel"`;

        expect(modIds(toml)).toEqual(["create", "ponder"]);
    });

    it("lists the items the log says do not exist, once each", () => {
        const line = "Parsing error loading recipe create:x: Unknown registry key in ResourceKey[minecraft:root / minecraft:item]: railcraft:brass_ingot; Second: Not a string";

        expect(missingItemsInLog(`${line}\n${line}\nUnknown registry key in ResourceKey[minecraft:root / minecraft:entity_type]: a:b`))
            .toEqual(["railcraft:brass_ingot"]);
    });
});

const PACKS = [
    { pack: "full", serverKind: "server", kinds: ["server", "launcher"] },
    ...listProfiles(CONFIG).map((profile) => ({
        pack: profile,
        serverKind: profileKind(profile, "server"),
        kinds: [profileKind(profile, "server"), profileKind(profile, "launcher")],
    })),
];

describe.each(PACKS)("$pack pack", ({ pack, serverKind, kinds }) => {
    const packRegistry = readRegistry(ROOT, pack);

    it("only gives and needs items that exist, apart from packs/<pack>.known.json", () => {
        const knownFile = path.join(ROOT, "packs", `${pack}.known.json`);
        const known = fs.existsSync(knownFile) ? JSON.parse(fs.readFileSync(knownFile, "utf-8")) as (Problem & { why: string })[] : [];
        const inFiles = known.filter((p) => /^(kubejs|world)\//.test(p.where));
        const line = (p: Problem) => `${p.where}: ${p.kind} ${p.ref}`;

        const found = kinds.flatMap((kind) => {
            const check = new PackCheck(packRegistry);
            check.checkStorage(path.join(CONFIG, kind, "storage"));
            return check.problems.map(line);
        });

        expect([...new Set(found)].sort()).toEqual(inFiles.map(line).sort());
    });

    it("has an item list made with the mods of its mod list (run `npm run registry` on a new dump)", () => {
        const projects = modProjects(JSON.parse(fs.readFileSync(path.join(CONFIG, serverKind, "modList.json"), "utf-8")) as ModList);

        expect(packRegistry.projects).toEqual(projects.sort());
    });
});
