import * as fs from "fs";
import * as path from "path";
import * as vm from "vm";
import { PackRegistry } from "./packRegistry";

export type ProblemKind = "output" | "input" | "tag" | "script";
/** `ref` is an item id, `#tag`, or the error of a script that did not run. */
export interface Problem { where: string; kind: ProblemKind; ref: string }

type Json = unknown;
type JsonObject = Record<string, Json>;

const OUTPUT_KEY = /result|output|secondar|tertiary/i;
const NOT_AN_ITEM_KEY = /fluid|chemical|chance|catalyst|target|adjacent|entity|enchantment|^predicate|sound|^color$|conditions$/i;
const ID = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/;

/** Keys that hold an item id as a plain string. */
const ITEM_KEY = /^items?$/;

const isObject = (value: Json): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);
/** Mods write a fluid stack as `{id|tag, amount}` and an item stack as `{id|item|tag, count}`. */
const isFluidStack = (node: JsonObject) => "amount" in node && !("count" in node) && !("item" in node);

export class PackCheck {
    private readonly items: Set<string>;
    private readonly itemTags: Set<string>;
    private readonly mods: Set<string>;
    readonly problems: Problem[] = [];

    constructor(private readonly registry: PackRegistry) {
        this.items = new Set(registry.items);
        this.itemTags = new Set(registry.itemTags);
        this.mods = new Set([...registry.mods, ...registry.items.map((item) => item.split(":")[0])]);
    }

    isLoaded(mod: string): boolean {
        return this.mods.has(mod);
    }

    private report(where: string, kind: ProblemKind, ref: string): void {
        if (!this.problems.some((p) => p.where === where && p.kind === kind && p.ref === ref)) {
            this.problems.push({ where, kind, ref });
        }
    }

    /** `ref` as KubeJS and recipes write it: `ns:item`, `#ns:tag`, `3x ns:item`, `ns:item[components]`. */
    private checkRef(where: string, kind: "output" | "input", ref: string): void {
        const id = ref.trim().replace(/^\d+x\s+/, "").replace(/[[{].*$/s, "");
        if (id.startsWith("#")) {
            if (!this.itemTags.has(id.slice(1))) this.report(where, kind === "output" ? "output" : "tag", id);
        } else if (!this.items.has(id)) {
            this.report(where, kind, id);
        }
    }

    checkRecipe(where: string, recipe: Json): void {
        if (isObject(recipe) && this.conditionsHold(recipe)) {
            for (const [key, value] of Object.entries(recipe)) {
                this.walk(where, key, value, OUTPUT_KEY.test(key));
            }
        }
    }

    private walk(where: string, key: string, node: Json, isOutput: boolean): void {
        if (NOT_AN_ITEM_KEY.test(key)) return;
        if (Array.isArray(node)) {
            node.forEach((child) => this.walk(where, key, child, isOutput));
        } else if (typeof node === "string") {
            if (isOutput && OUTPUT_KEY.test(key) && ID.test(node)) this.checkRef(where, "output", node);
            else if (ITEM_KEY.test(key)) this.checkRef(where, isOutput ? "output" : "input", node);
        } else if (isObject(node) && !isFluidStack(node)) {
            for (const [childKey, child] of Object.entries(node)) {
                if (childKey === "id" && typeof child === "string") {
                    this.checkRef(where, isOutput ? "output" : "input", child);
                } else if (childKey === "tag" && typeof child === "string") {
                    this.checkRef(where, isOutput ? "output" : "input", `#${child}`);
                } else if (childKey !== "components") {
                    this.walk(where, childKey, child, isOutput || OUTPUT_KEY.test(childKey));
                }
            }
        }
    }

    private conditionsHold(node: JsonObject): boolean {
        const conditions = node["neoforge:conditions"];
        return !Array.isArray(conditions) || conditions.every((condition) => this.conditionHolds(condition as JsonObject));
    }

    private conditionHolds(condition: JsonObject): boolean {
        switch (condition.type) {
            case "neoforge:mod_loaded": return this.isLoaded(String(condition.modid));
            case "neoforge:item_exists": return this.items.has(String(condition.item));
            case "neoforge:tag_empty": return !this.itemTags.has(String(condition.tag));
            case "neoforge:false": return false;
            case "neoforge:not": return !this.conditionHolds(condition.value as JsonObject);
            case "neoforge:and": return (condition.values as JsonObject[]).every((c) => this.conditionHolds(c));
            case "neoforge:or": return (condition.values as JsonObject[]).some((c) => this.conditionHolds(c));
            default: return true;
        }
    }

    checkLootTable(where: string, node: Json): void {
        if (Array.isArray(node)) {
            node.forEach((child) => this.checkLootTable(where, child));
        } else if (isObject(node) && this.conditionsHold(node)) {
            if (/^(minecraft:)?item$/.test(String(node.type)) && typeof node.name === "string") this.checkRef(where, "output", node.name);
            if (node.type === "minecraft:tag" && typeof node.name === "string") this.checkRef(where, "output", `#${node.name}`);
            Object.values(node).forEach((child) => this.checkLootTable(where, child));
        }
    }

    /**
     * Recipes the game loaded that can give nothing: a mod may name a tag as its result, and the tag is empty here.
     * Their ingredients are not checked, mods leave plenty of recipes for absent mods.
     */
    checkDump(recipes: { id: string; json?: unknown }[]): void {
        const dumped = new PackCheck(this.registry);
        recipes.forEach(({ id, json }) => dumped.checkRecipe(id, json));
        this.problems.push(...dumped.problems.filter((problem) => problem.kind === "output"));
    }

    checkStorage(storageDir: string): void {
        const kubejs = path.join(storageDir, "kubejs");
        const dataDir = path.join(kubejs, "data");
        for (const file of listFiles(dataDir, ".json")) {
            const where = path.relative(storageDir, file).split(path.sep).join("/");
            const folder = where.split("/")[3];
            if (folder === "recipe") this.checkRecipe(where, readJson(file));
            if (folder === "loot_table") this.checkLootTable(where, readJson(file));
        }
        const kits = path.join(storageDir, "world", "ftbessentials", "data.snbt");
        if (fs.existsSync(kits)) {
            for (const [, id] of fs.readFileSync(kits, "utf-8").matchAll(/\bid: "([^"]+)"/g)) {
                this.checkRef("world/ftbessentials/data.snbt", "output", id);
            }
        }
        this.runScripts(kubejs, storageDir);
    }

    /** Runs the KubeJS recipe scripts against a recorder: ids built in loops are only visible at run time. */
    private runScripts(kubejs: string, storageDir: string): void {
        const recipeHandlers: { where: string; handler: (event: unknown) => void }[] = [];
        let current = "";
        const ignoredEvents = new Proxy({}, { get: () => () => undefined });
        const context = vm.createContext({
            global: {},
            console: { log: () => undefined, warn: () => undefined, error: () => undefined, info: () => undefined },
            Platform: { isLoaded: (mod: string) => this.isLoaded(mod) },
            Item: { of: (ref: string) => ref },
            ServerEvents: new Proxy({}, {
                get: (_target, name) => name === "recipes"
                    ? (handler: (event: unknown) => void) => { recipeHandlers.push({ where: current, handler }); }
                    : () => undefined,
            }),
            BlockEvents: ignoredEvents,
            ItemEvents: ignoredEvents,
            LevelEvents: ignoredEvents,
            PlayerEvents: ignoredEvents,
            StartupEvents: ignoredEvents,
        });
        for (const folder of ["startup_scripts", "server_scripts"]) {
            const scripts = listFiles(path.join(kubejs, folder), ".js")
                .map((file) => ({ file, code: fs.readFileSync(file, "utf-8") }))
                .sort((a, b) => scriptPriority(b.code) - scriptPriority(a.code) || a.file.localeCompare(b.file));
            for (const { file, code } of scripts) {
                current = path.relative(storageDir, file).split(path.sep).join("/");
                this.guard(current, () => vm.runInContext(portable(code), context, { filename: current }));
            }
        }
        for (const { where, handler } of recipeHandlers) {
            this.guard(where, () => handler(this.recipeRecorder(where)));
        }
    }

    private guard(where: string, run: () => void): void {
        try {
            run();
        } catch (error) {
            this.report(where, "script", String(error));
        }
    }

    private recipeRecorder(where: string): Record<string, (...args: Json[]) => unknown> {
        const refs = (value: Json): string[] => {
            if (typeof value === "string") return [value];
            if (typeof value !== "object" || value === null) return [];
            return Object.values(value).flatMap(refs);
        };
        const chain: unknown = new Proxy({}, {
            get: (_target, name) => (_filter: Json, replacement: Json) => {
                if (name === "replaceIngredient") refs(replacement).forEach((ref) => this.checkRef(where, "input", ref));
                return chain;
            },
        });
        const crafted = (outputs: Json, inputs: Json) => {
            refs(outputs).forEach((ref) => this.checkRef(where, "output", ref));
            refs(inputs).forEach((ref) => this.checkRef(where, "input", ref));
            return chain;
        };
        return {
            custom: (recipe) => { this.checkRecipe(where, recipe); return chain; },
            shaped: (output, _pattern, key) => crafted(output, key),
            shapeless: crafted,
            smelting: crafted,
            blasting: crafted,
            stonecutting: crafted,
            replaceInput: (_filter, _match, replacement) => crafted([], replacement),
            replaceOutput: (_filter, _match, replacement) => crafted(replacement, []),
            remove: () => undefined,
        };
    }
}

/**
 * Two things Rhino accepts and Node refuses: the same `let` in two scripts of the shared scope, and a bare URL
 * (a label, then a comment) in front of a `const`.
 */
function portable(code: string): string {
    return code.replace(/^(let|const) /gm, "var ").replace(/^\s*https?:\/\//gm, "//");
}

function scriptPriority(code: string): number {
    return Number(/^\s*\/\/\s*priority:\s*(-?\d+)/m.exec(code)?.[1] ?? 0);
}

function readJson(file: string): Json {
    return JSON.parse(fs.readFileSync(file, "utf-8").replace(/^\uFEFF/, ""));
}

function listFiles(dir: string, extension: string): string[] {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return listFiles(full, extension);
        return entry.name.endsWith(extension) ? [full] : [];
    }).sort();
}
