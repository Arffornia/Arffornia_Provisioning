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
    /** Mod ids: a mod without items still answers `Platform.isLoaded`. */
    mods: string[];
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

export function readJsonLines<T>(file: string): T[] {
    return fs.readFileSync(file, "utf-8").split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as T);
}

export function buildRegistry(dumpDir: string, modList: ModList, mods: string[]): PackRegistry {
    const items = readJsonLines<{ id: string }>(path.join(dumpDir, "items.jsonl")).map((item) => item.id).sort();
    const tags = JSON.parse(fs.readFileSync(path.join(dumpDir, "tags.json"), "utf-8")) as Record<string, string[]>;
    return {
        schema: REGISTRY_SCHEMA,
        projects: modProjects(modList).sort(),
        mods: [...mods].sort(),
        items,
        itemTags: Object.keys(tags).filter((tag) => tags[tag].length > 0).sort(),
    };
}

/** Ids of the mods a `META-INF/neoforge.mods.toml` declares. */
export function modIds(modsToml: string): string[] {
    return modsToml.split(/^\s*\[\[/m)
        .filter((block) => /^mods\]\]/.test(block))
        .flatMap((block) => /^\s*modId\s*=\s*["']([^"']+)["']/m.exec(block)?.[1] ?? []);
}

/**
 * Items the server log says do not exist, mods' own recipes and loot tables included. The game drops such a recipe
 * at load, so the dump cannot show it.
 */
export function missingItemsInLog(log: string): string[] {
    const missing = log.matchAll(/Unknown registry key in ResourceKey\[minecraft:root \/ minecraft:item\]: ([a-z0-9_.-]+:[a-z0-9_.\/-]+)/g);
    return [...new Set([...missing].map(([, id]) => id))].sort();
}
