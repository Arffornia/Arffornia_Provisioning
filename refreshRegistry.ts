import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { PackCheck, Problem } from './src/packCheck';
import { ModList } from './src/packProfile';
import { buildRegistry, missingItemsInLog, modIds, readJsonLines, writeRegistry } from './src/packRegistry';

// The server folder holds mods/; the log is the one of the boot that wrote the dump.
const [pack, kind, dumpDir, serverDir, logFile] = process.argv.slice(2);
if (!logFile) {
    console.error('usage: npm run registry -- <full|profile> <server kind> <dump folder> <server folder> <server log>');
    process.exit(2);
}

// unzip exits with 11 when the file is not in the jar: a library, not a mod.
function modsToml(jar: string): string {
    const { status, stdout, stderr, error } = spawnSync('unzip', ['-p', jar, 'META-INF/neoforge.mods.toml'], { encoding: 'utf-8' });
    if (error) throw error;
    if (status !== 0 && status !== 11) throw new Error(`${jar}: ${stderr}`);
    return stdout;
}

const modsDir = path.join(serverDir, 'mods');
const jars = fs.readdirSync(modsDir).filter((name) => name.endsWith('.jar'));
const readConfig = (file: string) => JSON.parse(fs.readFileSync(path.join(__dirname, 'config', kind, file), 'utf-8'));
const modList = readConfig('modList.json') as ModList;
const lock = readConfig('modList.lock.json') as { files: Record<string, { path: string }> };
const expected = [
    ...Object.values(lock.files).map((file) => path.basename(file.path)),
    ...(modList.mods['github-releases'] ?? []).map((mod) => mod.assetName as string),
];
const differing = [...jars.filter((jar) => !expected.includes(jar)), ...expected.filter((jar) => !jars.includes(jar))];
if (differing.length > 0) {
    console.error(`The server did not run the mods of config/${kind}: ${differing.join(', ')}`);
    process.exit(1);
}
const mods = jars
    .flatMap((jar) => modIds(modsToml(path.join(modsDir, jar))));
const registry = buildRegistry(dumpDir, modList, mods);

const check = new PackCheck(registry);
const recipes = readJsonLines<{ id: string; json?: unknown }>(path.join(dumpDir, 'recipes.jsonl'));
check.checkDump(recipes);
missingItemsInLog(fs.readFileSync(logFile, 'utf-8')).forEach((ref) => check.problems.push({ where: 'server log', kind: 'output', ref }));
const knownFile = path.join(__dirname, 'packs', `${pack}.known.json`);
const known = fs.existsSync(knownFile) ? JSON.parse(fs.readFileSync(knownFile, 'utf-8')) as Problem[] : [];
const unknown = check.problems.filter(({ where, ref }) => !known.some((k) => k.ref === ref && (k.where === where || where === 'server log')));
if (unknown.length > 0) {
    console.error(`${unknown.length} recipes or loot tables give an item that does not exist here. Fix them or list them in ${knownFile}:`);
    unknown.forEach(({ where, ref }) => console.error(`  ${where}: ${ref}`));
    process.exit(1);
}
writeRegistry(__dirname, pack, registry);
console.log(`${pack}: ${registry.mods.length} mods, ${registry.items.length} items, ${registry.itemTags.length} item tags. ` +
    `${recipes.length} recipes, ${recipes.filter(({ json }) => !json).length} of them not checked: the dump has no data for them.`);
