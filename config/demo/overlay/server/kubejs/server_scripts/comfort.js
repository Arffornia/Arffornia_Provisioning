// A small group of friends plays here: one bed is enough, and nobody loses a base to a creeper.

const DAY_LENGTH = 24000;
// The game lets players sleep from 12542 to 23459.
const NIGHT_START = 12542;
const NIGHT_END = 23460;

ServerEvents.loaded((event) => {
  const server = event.server;
  if (!server.isDedicated()) return;
  // Set at every start: a gamerule changed by hand lasts until the next one.
  server.runCommandSilent("gamerule playersSleepingPercentage 1");
  server.runCommandSilent("gamerule doInsomnia false");
});

// The clock runs while nobody is online, so half of the first arrivals would be at night, without a tool.
PlayerEvents.loggedIn((event) => {
  const server = event.server;
  if (!server.isDedicated() || server.getPlayerCount() > 1) return;
  const level = server.overworld();
  const now = level.getDayTime();
  const hour = now % DAY_LENGTH;
  if (hour < NIGHT_START || hour >= NIGHT_END) return;
  level.setDayTime(now - hour + DAY_LENGTH);
  console.info(`[comfort] morning for ${event.player.username}, first on an empty server`);
});

// Not the mobGriefing gamerule: it would also stop sheep from grazing and villagers from farming.
LevelEvents.afterExplosion((event) => {
  const exploder = event.exploder;
  if (exploder && String(exploder.type) === "minecraft:creeper") event.removeAllAffectedBlocks();
});
