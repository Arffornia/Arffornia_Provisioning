import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript";

const CONFIG = path.join(__dirname, "..", "config");

function scripts(dir: string): string[] {
    return fs
        .readdirSync(dir, { recursive: true, encoding: "utf8" })
        .filter((file) => file.endsWith(".js") && file.split(path.sep).includes("kubejs"))
        .map((file) => path.join(dir, file));
}

/** Rhino, KubeJS's engine, keeps the first value of a `const` declared in a loop body: later turns read it unchanged. */
function constsInLoopBodies(source: ts.SourceFile): string[] {
    const found: string[] = [];
    const visit = (node: ts.Node, isInLoop: boolean): void => {
        if (isInLoop && ts.isVariableStatement(node) && (node.declarationList.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const) {
            found.push(`${source.fileName}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
        }
        const inside = ts.isFunctionLike(node) ? false : isInLoop || ts.isIterationStatement(node, false);
        ts.forEachChild(node, (child) => visit(child, inside));
    };
    visit(source, false);
    return found;
}

function parse(name: string, text: string): ts.SourceFile {
    return ts.createSourceFile(name, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
}

describe("KubeJS scripts", () => {
    it("finds a const in a loop body, not one in a function called from the loop", () => {
        const source = parse("a.js", "for (let i = 0; i < 2; i++) {\n  const x = i;\n  list.forEach(() => {\n    const y = i;\n  });\n}");

        expect(constsInLoopBodies(source)).toEqual(["a.js:2"]);
    });

    it("declare no const in a loop body", () => {
        const files = scripts(CONFIG);

        const found = files.flatMap((file) => constsInLoopBodies(parse(path.relative(CONFIG, file), fs.readFileSync(file, "utf8"))));

        expect(files.length).toBeGreaterThan(0);
        expect(found).toEqual([]);
    });
});
