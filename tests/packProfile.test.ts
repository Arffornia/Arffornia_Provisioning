import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { listProfiles, materializeProfile, profileKind, SIDES } from "../src/packProfile";

const REPO_CONFIG = path.join(__dirname, "..", "config");

const MOD_LIST = {
    mods: {
        curseforge: [
            { displayName: "Create", projectId: "1", fileId: "11" },
            { displayName: "Railcraft", projectId: "2", fileId: "22" },
        ],
        modrinth: [{ displayName: "Emotes", versionId: "abcdefgh" }],
    },
};

function snapshot(dir: string): Record<string, string> {
    return Object.fromEntries((fs.readdirSync(dir, { recursive: true }) as string[])
        .filter((file) => fs.statSync(path.join(dir, file)).isFile())
        .sort()
        .map((file) => [file, fs.readFileSync(path.join(dir, file), "latin1")]));
}

describe("materializeProfile", () => {
    let configDir: string;

    const write = (file: string, content: string | object) => {
        const full = path.join(configDir, file);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content));
    };
    const profile = (overrides: object = {}) => write("demo/profile.json", {
        schema: 1, about: "test", mods: { both: ["Create"], server: ["Emotes"] },
        files: { both: ["config/", "kubejs/gate.js"] }, patches: [], ...overrides,
    });
    const output = (file: string) => fs.readFileSync(path.join(configDir, "demo-server", file), "utf-8");

    beforeEach(() => {
        configDir = fs.mkdtempSync(path.join(os.tmpdir(), "pack-profile-"));
        write("server/modList.json", MOD_LIST);
        write("launcher/modList.json", MOD_LIST);
        write("server/modList.lock.json", { schema: 1, files: { "curseforge:1:11": "a", "curseforge:2:22": "b", "modrinth:abcdefgh": "c" } });
        write("server/storage/config/claims.snbt", "pvp: always");
        write("server/storage/kubejs/gate.js", "gate");
        write("server/storage/kubejs/railcraft.js", "railcraft");
        profile();
    });

    afterEach(() => fs.rmSync(configDir, { recursive: true, force: true }));

    it("keeps the versions of the full pack for the chosen mods only", () => {
        materializeProfile(configDir, "demo", "server");

        expect(JSON.parse(output("modList.json"))).toEqual({ mods: { curseforge: [MOD_LIST.mods.curseforge[0]], modrinth: MOD_LIST.mods.modrinth } });
    });

    it("locks the chosen mods only", () => {
        materializeProfile(configDir, "demo", "server");

        expect(JSON.parse(output("modList.lock.json"))).toEqual({ schema: 1, files: { "curseforge:1:11": "a", "modrinth:abcdefgh": "c" } });
    });

    describe("with a version of its own", () => {
        const versions = [{ displayName: "Create", fileId: "12", why: "test" }];

        it("lists that file and leaves the other mods alone", () => {
            profile({ versions });

            materializeProfile(configDir, "demo", "server");

            expect(JSON.parse(output("modList.json")).mods).toEqual({
                curseforge: [{ displayName: "Create", projectId: "1", fileId: "12" }],
                modrinth: MOD_LIST.mods.modrinth,
            });
        });

        it("keeps the lock entry `make locks` resolved for it, not the one of the full pack", () => {
            profile({ versions });
            write("demo-server/modList.lock.json", { schema: 1, files: { "curseforge:1:12": "own", "curseforge:9:99": "gone" } });

            materializeProfile(configDir, "demo", "server");

            expect(JSON.parse(output("modList.lock.json")).files).toEqual({ "curseforge:1:12": "own", "modrinth:abcdefgh": "c" });
        });
    });

    it("takes the chosen files, the patches and the overlays", () => {
        profile({ patches: [{ file: "config/claims.snbt", from: "always", to: "never", why: "test" }] });
        write("demo/overlay/both/kubejs/demo.js", "demo");

        materializeProfile(configDir, "demo", "server");

        expect(snapshot(path.join(configDir, "demo-server", "storage")))
            .toEqual({ "config/claims.snbt": "pvp: never", "kubejs/demo.js": "demo", "kubejs/gate.js": "gate" });
    });

    it.each([
        ["a mod the full pack does not have", { mods: { both: ["Botania"] } }, /Botania/],
        ["a version of a mod it does not take", { versions: [{ displayName: "Railcraft", fileId: "23", why: "test" }] }, /Railcraft/],
        ["a version the full pack has too", { versions: [{ displayName: "Create", fileId: "11", why: "test" }] }, /already has/],
        ["a file the full pack does not have", { files: { both: ["config/gone.toml"] } }, /gone\.toml/],
        ["a patch whose text changed in the full pack", { patches: [{ file: "config/claims.snbt", from: "sometimes", to: "never", why: "test" }] }, /0 times/],
        ["a patch of a file it does not take", { patches: [{ file: "kubejs/railcraft.js", from: "railcraft", to: "x", why: "test" }] }, /not selected/],
    ])("refuses %s", (_name, overrides, message) => {
        profile(overrides);

        expect(() => materializeProfile(configDir, "demo", "server")).toThrow(message);
    });

    it("writes an empty storage for a side that takes no file", () => {
        profile({ files: {} });

        materializeProfile(configDir, "demo", "server");

        expect(fs.readdirSync(path.join(configDir, "demo-server", "storage"))).toEqual([]);
    });

    it("refuses an overlay file that also comes from the full pack", () => {
        write("demo/overlay/server/kubejs/gate.js", "other");

        expect(() => materializeProfile(configDir, "demo", "server")).toThrow(/two places/);
    });
});

const COMMITTED = listProfiles(REPO_CONFIG).flatMap((profile) => SIDES.map((side) => ({ profile, side })));

// Without a profile Jest would refuse an empty table.
(COMMITTED.length > 0 ? describe.each(COMMITTED) : describe.skip.each([{ profile: "none", side: SIDES[0] }]))("committed $profile $side pack", ({ profile, side }) => {
    it("is what its profile cuts out of the full pack (run `make indexes`)", () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pack-fresh-"));
        try {
            fs.cpSync(REPO_CONFIG, tmp, { recursive: true });
            materializeProfile(tmp, profile, side);

            expect(snapshot(path.join(REPO_CONFIG, profileKind(profile, side)))).toEqual(snapshot(path.join(tmp, profileKind(profile, side))));
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});
