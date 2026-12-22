import fs from 'fs';
import path from 'path';
import { PackCheck } from './src/packCheck';
import { ModList } from './src/packProfile';
import { readDump, writeRegistry } from './src/packRegistry';

// npm run registry -- <pack> <config kind of its server> <dump folder of /arffornia dump recipes>
const [pack, kind, dumpDir] = process.argv.slice(2);
if (!pack || !kind || !dumpDir) {
    console.error('usage: npm run registry -- <full|demo> <server kind> <dump folder>');
    process.exit(2);
}
const modList = JSON.parse(fs.readFileSync(path.join(__dirname, 'config', kind, 'modList.json'), 'utf-8')) as ModList;
const { registry, recipes } = readDump(dumpDir, modList);
const check = new PackCheck(registry);
check.checkDump(recipes);
if (check.problems.length > 0) {
    console.error(`${check.problems.length} loaded recipes give an item that does not exist:`);
    check.problems.forEach((p) => console.error(`  ${p.where}: ${p.ref}`));
    process.exit(1);
}
writeRegistry(__dirname, pack, registry);
console.log(`${pack}: ${registry.items.length} items, ${registry.itemTags.length} item tags, ${recipes.length} recipes checked`);
