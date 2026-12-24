import * as fs from "fs";
import * as path from "path";
import { ModLock } from "./modLock";

export const SIDES = ["server", "launcher"] as const;
export type Side = typeof SIDES[number];

export interface ModEntry { displayName: string; projectId?: string; fileId?: string; versionId?: string; owner?: string; repoName?: string; assetName?: string }
export interface ModList { mods: Record<string, ModEntry[]> }

interface SideSelection { both?: string[]; server?: string[]; launcher?: string[] }
/** Another file of a CurseForge mod than the full pack has. */
interface VersionOverride { displayName: string; fileId: string; why: string }
interface TextPatch { file: string; from: string; to: string; why: string }

/** `config/<profile>/profile.json`: a smaller pack cut out of the full one. */
export interface PackProfile {
    schema: 1;
    about: string;
    /** Display names in `config/<side>/modList.json`: versions come from the full pack, except the ones in `versions`. */
    mods: SideSelection;
    versions?: VersionOverride[];
    /** Files of `config/<side>/storage`; a name ending with "/" takes the whole folder. */
    files: SideSelection;
    /** Exact text replacements in the files above. */
    patches: TextPatch[];
}

export function modProjects(list: ModList): string[] {
    return Object.entries(list.mods).flatMap(([source, entries]) => entries.map((entry) => {
        if (source === "curseforge") return `curseforge:${entry.projectId}`;
        if (source === "modrinth") return `modrinth:${entry.displayName}`;
        return `github:${entry.owner}/${entry.repoName}/${entry.assetName}`;
    }));
}

function readJson<T>(file: string): T {
    return JSON.parse(fs.readFileSync(file, "utf-8")) as T;
}

function listFiles(dir: string, base = ""): string[] {
    if (!fs.existsSync(path.join(dir, base))) return [];
    return fs.readdirSync(path.join(dir, base), { withFileTypes: true }).flatMap((entry) => {
        const relative = path.posix.join(base, entry.name);
        return entry.isDirectory() ? listFiles(dir, relative) : [relative];
    });
}

function selected(selection: SideSelection, side: Side): string[] {
    return [...(selection.both ?? []), ...(selection[side] ?? [])];
}

function requireSingleMatch(what: string, wanted: string[], found: string[]): void {
    const wrong = wanted.filter((name) => found.filter((f) => f === name).length !== 1);
    if (wrong.length > 0) {
        throw new Error(`${what}: not in the full pack exactly once: ${wrong.join(", ")}`);
    }
}

function withOverrides(mods: ModList["mods"], overrides: VersionOverride[]): ModList["mods"] {
    const fileIds = new Map(overrides.map((override) => [override.displayName, override.fileId]));
    return { ...mods, curseforge: (mods.curseforge ?? []).map((mod) => ({ ...mod, fileId: fileIds.get(mod.displayName) ?? mod.fileId })) };
}

/** An override left behind after the full pack caught up would hold the smaller pack back on the next upgrade. */
function checkOverrides(configDir: string, profile: PackProfile): void {
    const chosen = SIDES.flatMap((side) => (readJson<ModList>(path.join(configDir, side, "modList.json")).mods.curseforge ?? [])
        .filter((mod) => selected(profile.mods, side).includes(mod.displayName)));
    for (const { displayName, fileId } of profile.versions ?? []) {
        const files = chosen.filter((mod) => mod.displayName === displayName).map((mod) => mod.fileId);
        if (files.length === 0) throw new Error(`versions: ${displayName} is not a CurseForge mod of this profile`);
        if (files.includes(fileId)) throw new Error(`versions: the full pack already has file ${fileId} of ${displayName}, remove the entry`);
    }
}

function writeJson(file: string, value: unknown, indent: number): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value, null, indent) + "\n");
}

export function listProfiles(configDir: string): string[] {
    return fs.readdirSync(configDir).filter((name) => fs.existsSync(path.join(configDir, name, "profile.json"))).sort();
}

export function profileKind(profile: string, side: Side): string {
    return `${profile}-${side}`;
}

/**
 * Rebuild `config/<profile>-<side>/{modList.json,modList.lock.json,storage/}` from the full pack.
 * `config/<profile>/overlay/{both,<side>}` adds the files only this profile has.
 *
 * The lock keeps what it already knew of a file only this profile uses; `make locks` resolves the new ones.
 *
 * @throws If the profile names a mod, file or text that the full pack does not have.
 */
export function materializeProfile(configDir: string, profileName: string, side: Side): void {
    const profile = readJson<PackProfile>(path.join(configDir, profileName, "profile.json"));
    const kind = profileKind(profileName, side);
    const outDir = path.join(configDir, kind);

    const wantedMods = selected(profile.mods, side);
    const fullList = readJson<ModList>(path.join(configDir, side, "modList.json"));
    requireSingleMatch(`${kind} mods`, wantedMods, Object.values(fullList.mods).flat().map((entry) => entry.displayName));
    const wanted = new Set(wantedMods);
    checkOverrides(configDir, profile);
    const mods = withOverrides(Object.fromEntries(Object.entries(fullList.mods)
        .map(([source, entries]) => [source, entries.filter((entry) => wanted.has(entry.displayName))])), profile.versions ?? []);
    writeJson(path.join(outDir, "modList.json"), { mods }, 4);

    const fullLock = readJson<ModLock>(path.join(configDir, side, "modList.lock.json"));
    const ownLockPath = path.join(outDir, "modList.lock.json");
    const ownLock = fs.existsSync(ownLockPath) ? readJson<ModLock>(ownLockPath) : { files: {} };
    const lockKeys = new Set([
        ...(mods.curseforge ?? []).map((m) => `curseforge:${m.projectId}:${m.fileId}`),
        ...(mods.modrinth ?? []).map((m) => `modrinth:${m.versionId}`),
    ]);
    writeJson(ownLockPath, {
        ...fullLock,
        files: Object.fromEntries(Object.entries({ ...ownLock.files, ...fullLock.files })
            .filter(([key]) => lockKeys.has(key)).sort(([a], [b]) => (a < b ? -1 : 1))),
    }, 2);

    const fullStorage = path.join(configDir, side, "storage");
    const available = listFiles(fullStorage);
    const contents = new Map<string, Buffer>();
    for (const pattern of selected(profile.files, side)) {
        const matches = available.filter((file) => pattern.endsWith("/") ? file.startsWith(pattern) : file === pattern);
        if (matches.length === 0) {
            throw new Error(`${kind} files: ${pattern} is not in ${side}/storage`);
        }
        matches.forEach((file) => contents.set(file, fs.readFileSync(path.join(fullStorage, file))));
    }
    for (const patch of profile.patches) {
        const original = contents.get(patch.file);
        if (original === undefined) continue;
        const parts = original.toString("utf-8").split(patch.from);
        if (parts.length !== 2) {
            throw new Error(`${kind} patches: "${patch.from}" is ${parts.length - 1} times in ${patch.file}, expected once`);
        }
        contents.set(patch.file, Buffer.from(parts.join(patch.to), "utf-8"));
    }
    const neverApplied = profile.patches.filter((patch) => !SIDES.some((s) => selected(profile.files, s)
        .some((pattern) => pattern.endsWith("/") ? patch.file.startsWith(pattern) : patch.file === pattern)));
    if (neverApplied.length > 0) {
        throw new Error(`${kind} patches: file not selected: ${neverApplied.map((patch) => patch.file).join(", ")}`);
    }
    for (const layer of ["both", side]) {
        const overlayDir = path.join(configDir, profileName, "overlay", layer);
        for (const file of listFiles(overlayDir)) {
            if (contents.has(file)) {
                throw new Error(`${kind}: ${file} comes from two places`);
            }
            contents.set(file, fs.readFileSync(path.join(overlayDir, file)));
        }
    }

    const storageDir = path.join(outDir, "storage");
    fs.rmSync(storageDir, { recursive: true, force: true });
    fs.mkdirSync(storageDir, { recursive: true });
    for (const [file, content] of contents) {
        fs.mkdirSync(path.dirname(path.join(storageDir, file)), { recursive: true });
        fs.writeFileSync(path.join(storageDir, file), content);
    }
}
