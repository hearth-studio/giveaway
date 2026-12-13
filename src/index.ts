import { Client, Collection, Events, GatewayIntentBits, MessageFlags, type Interaction } from "discord.js";
import { loadCommands } from "./commands/index.js";
import { deleteChannelData, deleteGuildData, dueGiveaways, pruneEnded, pruneUnposted, storedGuildIds } from "./db.js";
import { KEEP_ENDED, finishGiveaway } from "./giveaway.js";
import { handleEnter, handleLeave } from "./interactions/enter.js";
import type { Command } from "./types.js";

const token = process.env.DISCORD_TOKEN;
if (!token) throw new Error("DISCORD_TOKEN is missing. Copy .env.example to .env and fill it in.");

// Guilds is the only intent needed: entries come from button presses, never from reading messages.
const client = new Client({ intents: [GatewayIntentBits.Guilds] });

const commands = new Collection<string, Command>();
for (const cmd of await loadCommands()) commands.set(cmd.data.name, cmd);

const TICK = 15_000;
let ticking = false;

/** Ends every giveaway whose time is up. A failure is retried on the next tick. */
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    for (const g of dueGiveaways(Date.now())) {
      await finishGiveaway(client, g.id).catch((err) => console.error(`[end ${g.id}]`, err));
    }
  } finally {
    ticking = false;
  }
}

function prune() {
  const n = pruneEnded(Date.now() - KEEP_ENDED);
  if (n) console.log(`Deleted ${n} giveaway(s) that ended over 7 days ago`);
}

client.once(Events.ClientReady, (c) => {
  console.log(`Ready as ${c.user.tag} in ${c.guilds.cache.size} server(s) with ${commands.size} command(s)`);
  const unposted = pruneUnposted();
  if (unposted) console.log(`Deleted ${unposted} giveaway(s) that were never posted`);
  // Catch removals that happened while the bot was offline. Single-process only (no sharding).
  const gone = storedGuildIds().filter((id) => !c.guilds.cache.has(id));
  for (const id of gone) deleteGuildData(id);
  if (gone.length) console.log(`Deleted giveaways for ${gone.length} server(s) giveaway was removed from while offline`);
  prune();
  // Giveaways that ended while the bot was offline end on the first tick.
  void tick();
  setInterval(() => void tick(), TICK);
  setInterval(prune, 6 * 3_600_000);
});

client.on(Events.GuildCreate, () => {
  console.log(`Joined a server (now in ${client.guilds.cache.size})`);
});

client.on(Events.GuildDelete, (guild) => {
  if (!guild.available) return;
  deleteGuildData(guild.id);
  console.log(`Removed from a server (now in ${client.guilds.cache.size}); its giveaways were deleted`);
});

client.on(Events.ChannelDelete, (channel) => {
  if (channel.isDMBased()) return;
  const n = deleteChannelData(channel.id);
  if (n) console.log(`A channel was deleted; removed its ${n} giveaway(s)`);
});

async function replyError(interaction: Interaction, label: string, err: unknown) {
  console.error(`[${label}]`, err);
  if (!interaction.isRepliable()) return;
  const msg = { content: "Something went wrong. Please try again.", flags: MessageFlags.Ephemeral } as const;
  if (interaction.replied || interaction.deferred) await interaction.followUp(msg).catch(() => {});
  else await interaction.reply(msg).catch(() => {});
}

client.on(Events.InteractionCreate, async (interaction) => {
  if (interaction.isButton()) {
    const id = interaction.customId;
    if (id.startsWith("gw:enter:")) await handleEnter(interaction).catch((err) => replyError(interaction, "enter", err));
    else if (id.startsWith("gw:leave:")) await handleLeave(interaction).catch((err) => replyError(interaction, "leave", err));
    return;
  }

  if (interaction.isChatInputCommand()) {
    const command = commands.get(interaction.commandName);
    if (!command) return;
    await command.execute(interaction).catch((err) => replyError(interaction, `/${interaction.commandName}`, err));
  }
});

await client.login(token);
