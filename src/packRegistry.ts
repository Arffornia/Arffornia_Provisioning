import * as fs from "fs";
import * as path from "path";
import * as zlib from "zlib";
import { modProjects, ModList } from "./packProfile";

export const REGISTRY_SCHEMA = 1;

/** What a booted server of the pack knows, taken from an `/arffornia dump recipes` folder. */
export interface PackRegistry {
    schema: number;
    /** Mods the dumped server had, without their versions. */
    projects: string[];
    items: string[];
    /** Item tags that hold at least one item. */
    itemTags: string[];
}

export function registryPath(root: string, pack: string): string {
    return path.join(root, "packs", `${pack}.registry.json.gz`);
}

export function readRegistry(root: string, pack: string): PackRegistry {
    const registry = JSON.parse(zlib.gunzipSync(fs.readFileSync(registryPath(root, pack))).toString("utf-8")) as PackRegistry;
    if (registry.schema !== REGISTRY_SCHEMA) {
        throw new Error(`${pack}: registry schema ${registry.schema}, expected ${REGISTRY_SCHEMA}`);
    }
    return registry;
}

export function writeRegistry(root: string, pack: string, registry: PackRegistry): void {
    fs.mkdirSync(path.dirname(registryPath(root, pack)), { recursive: true });
    fs.writeFileSync(registryPath(root, pack), zlib.gzipSync(JSON.stringify(registry), { level: 9 }));
}

function readJsonLines<T>(file: string): T[] {
    return fs.readFileSync(file, "utf-8").split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as T);
}

export interface DumpedRecipe { id: string; type: string; result?: { item?: string }; json?: unknown }

export function readDump(dumpDir: string, modList: ModList): { registry: PackRegistry; recipes: DumpedRecipe[] } {
    const items = readJsonLines<{ id: string }>(path.join(dumpDir, "items.jsonl")).map((item) => item.id).sort();
    const tags = JSON.parse(fs.readFileSync(path.join(dumpDir, "tags.json"), "utf-8")) as Record<string, string[]>;
    return {
        registry: {
            schema: REGISTRY_SCHEMA,
            projects: modProjects(modList).sort(),
            items,
            itemTags: Object.keys(tags).filter((tag) => tags[tag].length > 0).sort(),
        },
        recipes: readJsonLines<DumpedRecipe>(path.join(dumpDir, "recipes.jsonl")),
    };
}
