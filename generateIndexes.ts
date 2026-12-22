import { generateIndex } from '@arffornia/nexus_mods';
import path from 'path';
import { listProfiles, materializeProfile, profileKind, SIDES } from './src/packProfile';
import { hasOverlay, materializeStorage } from './src/storageTree';

const configDir = path.join(__dirname, 'config');
const profileKinds = new Map(listProfiles(configDir)
    .flatMap((profile) => SIDES.map((side) => [profileKind(profile, side), { profile, side }] as const)));

function assemble(kind: string) {
    const derived = profileKinds.get(kind);
    if (derived) {
        console.log(`🧩 Cutting ${kind} out of the ${derived.side} pack`);
        materializeProfile(configDir, derived.profile, derived.side);
    } else if (hasOverlay(configDir, kind)) {
        console.log(`🧩 Assembling ${kind} storage from shared + overlay`);
        materializeStorage(configDir, kind);
    }
}

async function main() {
    const args = process.argv.slice(2);
    // Profiles are cut out of the assembled server and launcher trees, so they come last.
    const kinds = args.length > 0 ? args : ['proxy', 'server', 'launcher', ...profileKinds.keys()];

    for (const kind of kinds) {
        assemble(kind);
        await generateIndex(path.join(configDir, kind, 'storage'), path.join(configDir, kind, 'index.json'));
        console.log(`✅ ${kind} index generation completed successfully.`);
    }
}

main().catch((error) => {
    console.error('❌ Failed to generate the indexes:', error);
    process.exit(1);
});
