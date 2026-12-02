import * as fs from "fs";
import * as path from "path";

export const SHARED_DIR = "shared";

function listFiles(dir: string): string[] {
    if (!fs.existsSync(dir)) {
        return [];
    }
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? listFiles(full).map((f) => path.join(entry.name, f)) : [entry.name];
    });
}

/** True for a kind that is assembled from `config/shared/storage` plus `config/<kind>/overlay`. */
export function hasOverlay(configDir: string, kind: string): boolean {
    return fs.existsSync(path.join(configDir, kind, "overlay"));
}

/**
 * Rebuild `config/<kind>/storage` from the shared tree and the kind's overlay.
 * The result stays committed because clients fetch every file by URL from `config/<kind>/storage/`.
 *
 * @throws If a path exists in both the shared tree and the overlay: a file has one source only.
 */
export function materializeStorage(configDir: string, kind: string): string[] {
    const sharedDir = path.join(configDir, SHARED_DIR, "storage");
    const overlayDir = path.join(configDir, kind, "overlay");
    const storageDir = path.join(configDir, kind, "storage");

    const shared = new Set(listFiles(sharedDir));
    const overlay = listFiles(overlayDir);
    const conflicts = overlay.filter((f) => shared.has(f));
    if (conflicts.length > 0) {
        throw new Error(`${kind}: in both shared/storage and ${kind}/overlay: ${conflicts.join(", ")}`);
    }

    fs.rmSync(storageDir, { recursive: true, force: true });
    const copied: string[] = [];
    for (const [root, files] of [[sharedDir, [...shared]], [overlayDir, overlay]] as const) {
        for (const file of files) {
            const target = path.join(storageDir, file);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.copyFileSync(path.join(root, file), target);
            copied.push(file);
        }
    }
    return copied.sort();
}
