ServerEvents.recipes((event) => {
  // This line and the decompressions below are copied from the full pack, whose other scripts name absent mods.
  event.remove({ id: "mekanism:compat/ae2/certus_quartz_dust_to_silicon" });

  // Create crushes this block into 18 nuggets: 1.25 ingots of infused gold came back as 2, without end.
  event.remove({ id: "mekanism:metallurgic_infusing/blackstone_to_gilded_blackstone" });

  // Create cuts one plank into each of these: sawed back, a trapdoor gave three planks.
  event.remove({ id: /^mekanism:sawing\/(door|trapdoor|fence_gate|pressure_plate)\// });

  // The vanilla crafter has no player behind it, so it makes any recipe a goal still locks.
  event.remove({ id: "minecraft:crafter" });

  // Teams keep chunks loaded from the FTB Chunks map, and AE2 has no setting that turns its own loader off.
  event.remove({ id: "ae2:network/blocks/spatial_anchor" });

  // Mystical Agriculture gives these through tags that no mod of the demo fills: crafted, they give nothing.
  const emptyEssenceRecipes = [
    "common/aluminum_ingot",
    "common/constantan_ingot",
    "common/electrum_ingot",
    "common/graphite_ingot",
    "common/invar_ingot",
    "common/iridium_ingot",
    "common/nickel_ingot",
    "common/niter",
    "common/platinum_ingot",
    "common/rubber",
    "common/saltpeter",
    "common/silver_ingot",
    "gems/apatite",
    "gems/peridot",
    "gems/ruby",
    "gems/sapphire",
  ];
  emptyEssenceRecipes.forEach((name) => {
    event.remove({ id: `mysticalagriculture:essence/${name}` });
  });

  const decompressions = [
    ["minecraft:quartz_block", "minecraft:quartz"],
    ["minecraft:amethyst_block", "minecraft:amethyst_shard"],
    ["minecraft:clay", "minecraft:clay_ball"],
    ["minecraft:glowstone", "minecraft:glowstone_dust"],
    ["minecraft:honeycomb_block", "minecraft:honeycomb"],
  ];
  decompressions.forEach(([block, item]) => {
    event.shapeless(Item.of(item, 4), [block]);
  });
});
