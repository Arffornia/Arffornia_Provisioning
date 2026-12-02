import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { hasOverlay, materializeStorage } from "../src/storageTree";

const REPO_CONFIG = path.join(__dirname, "..", "config");

function write(root: string, rel: string, content: string): void {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
}

function walk(dir: string): Map<string, string> {
    const out = new Map<string, string>();
    const visit = (d: string, prefix: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const rel = path.join(prefix, e.name);
            if (e.isDirectory()) visit(path.join(d, e.name), rel);
            else out.set(rel, fs.readFileSync(path.join(d, e.name), "latin1"));
        }
    };
    if (fs.existsSync(dir)) visit(dir, "");
    return out;
}

describe("materializeStorage", () => {
    let configDir: string;

    beforeEach(() => {
        configDir = fs.mkdtempSync(path.join(os.tmpdir(), "storage-tree-"));
    });

    afterEach(() => {
        fs.rmSync(configDir, { recursive: true, force: true });
    });

    it("merges the shared tree and the overlay into the kind's storage", () => {
        write(configDir, "shared/storage/kubejs/a.js", "shared");
        write(configDir, "server/overlay/ops.json", "ops");

        materializeStorage(configDir, "server");

        expect(walk(path.join(configDir, "server", "storage"))).toEqual(
            new Map([[path.join("kubejs", "a.js"), "shared"], ["ops.json", "ops"]]),
        );
    });

    it("drops files that were removed from the sources", () => {
        write(configDir, "shared/storage/a.txt", "a");
        write(configDir, "server/overlay/b.txt", "b");
        write(configDir, "server/storage/stale.txt", "old");

        materializeStorage(configDir, "server");

        expect([...walk(path.join(configDir, "server", "storage")).keys()].sort()).toEqual(["a.txt", "b.txt"]);
    });

    it("refuses a path present in both the shared tree and the overlay", () => {
        write(configDir, "shared/storage/config/x.toml", "shared");
        write(configDir, "launcher/overlay/config/x.toml", "overlay");

        expect(() => materializeStorage(configDir, "launcher")).toThrow(/x\.toml/);
    });

    it("keeps binary content byte for byte", () => {
        const bytes = Buffer.from([0, 255, 128, 10, 13, 0]);
        fs.mkdirSync(path.join(configDir, "shared", "storage"), { recursive: true });
        fs.writeFileSync(path.join(configDir, "shared", "storage", "x.bin"), bytes);
        fs.mkdirSync(path.join(configDir, "server", "overlay"), { recursive: true });

        materializeStorage(configDir, "server");

        expect(fs.readFileSync(path.join(configDir, "server", "storage", "x.bin"))).toEqual(bytes);
    });

    it("only treats kinds with an overlay folder as assembled", () => {
        write(configDir, "proxy/storage/velocity.toml", "v");
        write(configDir, "server/overlay/ops.json", "ops");

        expect([hasOverlay(configDir, "proxy"), hasOverlay(configDir, "server")]).toEqual([false, true]);
    });
});

describe.each(["server", "launcher"])("committed %s storage", (kind) => {
    it("equals shared/storage plus the overlay (run `make indexes`)", () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "storage-fresh-"));
        try {
            fs.cpSync(REPO_CONFIG, tmp, { recursive: true });
            materializeStorage(tmp, kind);

            expect(walk(path.join(REPO_CONFIG, kind, "storage"))).toEqual(walk(path.join(tmp, kind, "storage")));
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});
