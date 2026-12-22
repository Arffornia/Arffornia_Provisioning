import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { ModList } from './src/packProfile';
import { buildRegistry, missingItemsInLog, modIds, writeRegistry } from './src/packRegistry';

// The server folder holds mods/; the log is the one of the boot that wrote the dump.
const [pack, kind, dumpDir, serverDir, logFile] = process.argv.slice(2);
if (!logFile) {
    console.error('usage: npm run registry -- <full|profile> <server kind> <dump folder> <server folder> <server log>');
    process.exit(2);
}

const knownFile = path.join(__dirname, 'packs', `${pack}.known.json`);
const known = fs.existsSync(knownFile) ? JSON.parse(fs.readFileSync(knownFile, 'utf-8')) as { ref: string }[] : [];
const missing = missingItemsInLog(fs.readFileSync(logFile, 'utf-8')).filter((id) => !known.some(({ ref }) => ref === id));
if (missing.length > 0) {
    console.error(`The server log names items that do not exist: ${missing.join(', ')}`);
    process.exit(1);
}

// unzip exits with 11 when the file is not in the jar: a library, not a mod.
function modsToml(jar: string): string {
    const { status, stdout, stderr, error } = spawnSync('unzip', ['-p', jar, 'META-INF/neoforge.mods.toml'], { encoding: 'utf-8' });
    if (error) throw error;
    if (status !== 0 && status !== 11) throw new Error(`${jar}: ${stderr}`);
    return stdout;
}

const modsDir = path.join(serverDir, 'mods');
const mods = fs.readdirSync(modsDir).filter((name) => name.endsWith('.jar'))
    .flatMap((jar) => modIds(modsToml(path.join(modsDir, jar))));
const modList = JSON.parse(fs.readFileSync(path.join(__dirname, 'config', kind, 'modList.json'), 'utf-8')) as ModList;
const registry = buildRegistry(dumpDir, modList, mods);
writeRegistry(__dirname, pack, registry);
console.log(`${pack}: ${registry.mods.length} mods, ${registry.items.length} items, ${registry.itemTags.length} item tags`);
