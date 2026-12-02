// Spec 023: one tutorial gate next to the overworld spawn, placed once per world.

const TUTORIAL_GATE_BLOCK = "arffornia:tutorial_gate";
const TUTORIAL_GATE_TUTORIAL = "arffornia:new_player";
// Once set, the script never places again, so admins can move or remove the gate.
const TUTORIAL_GATE_DATA_KEY = "arffornia_tutorial_gate";
// Not on the spawn block itself: players appear there and would trigger the gate's countdown.
const TUTORIAL_GATE_MIN_DISTANCE = 3;
const TUTORIAL_GATE_MAX_DISTANCE = 6;
const TUTORIAL_GATE_Y_RANGE = 8;

function tutorialGateIsGate(level, x, y, z) {
  return String(level.getBlock(x, y, z).getId()) === TUTORIAL_GATE_BLOCK;
}

function tutorialGateFindExisting(level, spawn) {
  const r = TUTORIAL_GATE_MAX_DISTANCE;
  for (let dx = -r; dx <= r; dx++) {
    for (let dz = -r; dz <= r; dz++) {
      for (let dy = -TUTORIAL_GATE_Y_RANGE; dy <= TUTORIAL_GATE_Y_RANGE; dy++) {
        const x = spawn.getX() + dx;
        const y = spawn.getY() + dy;
        const z = spawn.getZ() + dz;
        if (tutorialGateIsGate(level, x, y, z)) return [x, y, z];
      }
    }
  }
  return null;
}

function tutorialGateCanStand(level, x, y, z) {
  const block = level.getBlock(x, y, z);
  const below = block.getDown();
  return (
    block.getBlockState().isAir() &&
    block.getUp().getBlockState().isAir() &&
    below.getBlockState().isCollisionShapeFullBlock(level, below.getPos())
  );
}

// Height closest to the spawn's first, then ring by ring, so the gate sits where players stand rather than on a roof.
function tutorialGateFindSpot(level, spawn) {
  for (let i = 0; i <= 2 * TUTORIAL_GATE_Y_RANGE; i++) {
    const y = spawn.getY() + (i % 2 === 0 ? i / 2 : -(i + 1) / 2);
    for (let d = TUTORIAL_GATE_MIN_DISTANCE; d <= TUTORIAL_GATE_MAX_DISTANCE; d++) {
      for (let dx = -d; dx <= d; dx++) {
        for (let dz = -d; dz <= d; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== d) continue;
          const x = spawn.getX() + dx;
          const z = spawn.getZ() + dz;
          if (tutorialGateCanStand(level, x, y, z)) return [x, y, z];
        }
      }
    }
  }
  return null;
}

ServerEvents.loaded((event) => {
  const server = event.server;
  if (!server.isDedicatedServer()) return;
  const data = server.getPersistentData();
  if (data.contains(TUTORIAL_GATE_DATA_KEY)) return;

  const level = server.overworld();
  const spawn = level.getSharedSpawnPos();
  const existing = tutorialGateFindExisting(level, spawn);
  if (existing) {
    data.putString(TUTORIAL_GATE_DATA_KEY, existing.join(" "));
    return;
  }

  const spot = tutorialGateFindSpot(level, spawn);
  if (!spot) {
    console.warn(`[tutorial gate] no free spot within ${TUTORIAL_GATE_MAX_DISTANCE} blocks of spawn ${spawn.toShortString()}`);
    return;
  }
  const pos = spot.join(" ");
  server.runCommandSilent(`setblock ${pos} ${TUTORIAL_GATE_BLOCK}`);
  // An Arffornia mod without the gate block makes setblock fail: try again on the next boot.
  if (!tutorialGateIsGate(level, spot[0], spot[1], spot[2])) {
    console.warn(`[tutorial gate] could not place ${TUTORIAL_GATE_BLOCK} at ${pos}`);
    return;
  }
  server.runCommandSilent(`tutorial admin gate ${pos} ${TUTORIAL_GATE_TUTORIAL}`);
  data.putString(TUTORIAL_GATE_DATA_KEY, pos);
  console.info(`[tutorial gate] placed at ${pos}, bound to ${TUTORIAL_GATE_TUTORIAL}`);
});
