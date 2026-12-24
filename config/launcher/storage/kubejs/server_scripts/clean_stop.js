// LuckPerms shuts down before the game removes the players still online. FTB Chunks then asks it for a
// permission, the stop crashes, and the last minutes of the world are never saved while inventories are.
// Players leave here instead, while LuckPerms still answers.

const CLEAN_STOP_TIMEOUT_MS = 5000;

ServerEvents.unloaded((event) => {
  const server = event.server;
  if (!server.isDedicated()) return;

  const leaving = [];
  server.getPlayerList().getPlayers().forEach((player) => leaving.push(player));
  if (leaving.length === 0) return;
  // The game's own key: every client already has it in its language, so the pack does not define it.
  const reason = Component.translatable("multiplayer.disconnect.server_shutdown");
  leaving.forEach((player) => player.kick(reason));

  // The socket closes on a network thread: until then the player still counts as online.
  const deadline = Date.now() + CLEAN_STOP_TIMEOUT_MS;
  while (server.getPlayerCount() > 0 && Date.now() < deadline) {
    leaving.forEach((player) => {
      if (server.getPlayerList().getPlayers().contains(player)) player.connection.getConnection().handleDisconnection();
    });
  }
  console.info(`[clean stop] ${leaving.length - server.getPlayerCount()} of ${leaving.length} players left before the save`);
});
