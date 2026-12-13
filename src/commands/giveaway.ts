import {
  ChannelType,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildTextBasedChannel,
} from "discord.js";
import {
  activeGiveaways,
  attachMessage,
  countActive,
  createGiveaway,
  deleteGiveaway,
  endNow,
  entryCount,
  getGiveaway,
  giveawayByMessage,
  type Giveaway,
} from "../db.js";
import {
  BRAND_COLOR,
  KEEP_ENDED,
  MANAGER_ROLE,
  MAX_ACTIVE,
  MAX_DESCRIPTION,
  MAX_DURATION,
  MAX_PRIZE,
  MAX_WINNERS,
  MIN_DURATION,
  botProblem,
  canManage,
  finishGiveaway,
  formatDuration,
  giveawayMessage,
  isBusy,
  messageLink,
  parseDuration,
  rerollGiveaway,
} from "../giveaway.js";
import type { Command } from "../types.js";

type Cached = ChatInputCommandInteraction<"cached">;

const ephemeral = MessageFlags.Ephemeral;

const command: Command = {
  data: new SlashCommandBuilder()
    .setName("giveaway")
    .setDescription("Run giveaways in this server.")
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((s) =>
      s
        .setName("start")
        .setDescription("Start a giveaway.")
        .addStringOption((o) => o.setName("prize").setDescription("What's being given away").setRequired(true).setMaxLength(MAX_PRIZE))
        .addStringOption((o) =>
          o.setName("duration").setDescription("How long it runs, like 30m, 2h, 1d 12h (1 minute to 30 days)").setRequired(true).setMaxLength(40),
        )
        .addIntegerOption((o) =>
          o.setName("winners").setDescription("How many winners (default 1)").setMinValue(1).setMaxValue(MAX_WINNERS),
        )
        .addRoleOption((o) => o.setName("required_role").setDescription("Only members with this role can enter"))
        .addStringOption((o) =>
          o.setName("description").setDescription("Extra details shown on the giveaway").setMaxLength(MAX_DESCRIPTION),
        )
        .addChannelOption((o) =>
          o
            .setName("channel")
            .setDescription("Where to post it (default: this channel)")
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName("end")
        .setDescription("End a giveaway now and draw the winners.")
        .addStringOption((o) => o.setName("message").setDescription("Link or ID of the giveaway message").setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName("reroll")
        .setDescription("Draw new winners for an ended giveaway.")
        .addStringOption((o) => o.setName("message").setDescription("Link or ID of the giveaway message").setRequired(true))
        .addIntegerOption((o) =>
          o.setName("count").setDescription("How many new winners (default 1)").setMinValue(1).setMaxValue(MAX_WINNERS),
        ),
    )
    .addSubcommand((s) => s.setName("list").setDescription("Show the giveaways running in this server.")),

  async execute(interaction) {
    if (!interaction.inCachedGuild()) {
      await interaction.reply({ content: "Use this in a server.", flags: ephemeral });
      return;
    }
    const sub = interaction.options.getSubcommand();
    if (sub === "list") return list(interaction);

    if (!canManage(interaction.member)) {
      await interaction.reply({
        content: `You need **Manage Server** or a role named **${MANAGER_ROLE}** to run giveaways.`,
        flags: ephemeral,
      });
      return;
    }
    if (sub === "start") return start(interaction);
    if (sub === "end") return end(interaction);
    if (sub === "reroll") return reroll(interaction);
  },
};

export default command;

async function start(interaction: Cached) {
  const prize = interaction.options.getString("prize", true).trim();
  const durationText = interaction.options.getString("duration", true);
  const winnerCount = interaction.options.getInteger("winners") ?? 1;
  const role = interaction.options.getRole("required_role");
  const description = interaction.options.getString("description")?.trim() || null;
  const picked = interaction.options.getChannel("channel");
  const channel = (picked ? interaction.guild.channels.cache.get(picked.id) : interaction.channel) as
    | GuildTextBasedChannel
    | null
    | undefined;

  const duration = parseDuration(durationText);
  if (duration === null) {
    await interaction.reply({ content: "I couldn't read that duration. Try something like `30m`, `2h`, `1d 12h` or `1w`.", flags: ephemeral });
    return;
  }
  if (duration < MIN_DURATION || duration > MAX_DURATION) {
    await interaction.reply({ content: "Giveaways can run from 1 minute to 30 days.", flags: ephemeral });
    return;
  }
  if (!prize) {
    await interaction.reply({ content: "The prize can't be empty.", flags: ephemeral });
    return;
  }
  if (role && role.id === interaction.guildId) {
    await interaction.reply({ content: "Everyone has @everyone. Leave `required_role` empty instead.", flags: ephemeral });
    return;
  }
  if (!channel || !channel.isTextBased()) {
    await interaction.reply({ content: "I can't post in that channel.", flags: ephemeral });
    return;
  }
  const problem = botProblem(channel);
  if (problem) {
    await interaction.reply({ content: problem, flags: ephemeral });
    return;
  }
  if (countActive(interaction.guildId) >= MAX_ACTIVE) {
    await interaction.reply({
      content: `This server already has ${MAX_ACTIVE} giveaways running, the most allowed. End one first (\`/giveaway list\`).`,
      flags: ephemeral,
    });
    return;
  }

  const id = createGiveaway({
    guildId: interaction.guildId,
    channelId: channel.id,
    hostId: interaction.user.id,
    prize,
    description,
    winnerCount,
    requiredRoleId: role?.id ?? null,
    endsAt: Date.now() + duration,
  });
  const g = getGiveaway(id)!;
  let messageId: string;
  try {
    const message = await channel.send({ ...giveawayMessage(g), allowedMentions: { parse: [] } });
    messageId = message.id;
  } catch (err) {
    deleteGiveaway(id);
    throw err;
  }
  attachMessage(id, messageId);
  await interaction.reply({
    content: `Giveaway started in ${channel} for **${prize}**. It ends in ${formatDuration(duration)}. ${messageLink({ ...g, messageId })}`,
    flags: ephemeral,
  });
}

/** Accepts a message link (https://discord.com/channels/g/c/m) or a bare ID. */
export function parseMessageId(input: string): string | null {
  const s = input.trim();
  const link = s.match(/channels\/(?:\d+|@me)\/\d{17,20}\/(\d{17,20})/);
  if (link) return link[1];
  return /^\d{17,20}$/.test(s) ? s : null;
}

async function findGiveaway(interaction: Cached): Promise<Giveaway | null> {
  const messageId = parseMessageId(interaction.options.getString("message", true));
  const g = messageId ? giveawayByMessage(interaction.guildId, messageId) : null;
  if (!g) {
    await interaction.reply({
      content: messageId
        ? "That isn't one of my giveaways in this server. Ended giveaways are forgotten after 7 days."
        : "That isn't a message link or ID. Right-click the giveaway → Copy Message Link.",
      flags: ephemeral,
    });
  }
  return g;
}

async function end(interaction: Cached) {
  const g = await findGiveaway(interaction);
  if (!g) return;
  if (g.ended) {
    await interaction.reply({ content: "That giveaway has already ended. Use `/giveaway reroll` to draw new winners.", flags: ephemeral });
    return;
  }
  if (isBusy(g.id)) {
    await interaction.reply({ content: "That giveaway is ending right now.", flags: ephemeral });
    return;
  }
  await interaction.deferReply({ flags: ephemeral });
  endNow(g.id, Date.now());
  const ended = await finishGiveaway(interaction.client, g.id);
  if (!ended) {
    await interaction.editReply("That giveaway is ending right now.");
    return;
  }
  const n = ended.winnerIds?.length ?? 0;
  await interaction.editReply(
    n ? `Ended. ${n} winner${n > 1 ? "s were" : " was"} announced: ${messageLink(ended)}` : `Ended with no valid entries: ${messageLink(ended)}`,
  );
}

async function reroll(interaction: Cached) {
  const g = await findGiveaway(interaction);
  if (!g) return;
  if (!g.ended) {
    await interaction.reply({ content: "That giveaway is still running. Use `/giveaway end` to end it now.", flags: ephemeral });
    return;
  }
  await interaction.deferReply({ flags: ephemeral });
  const count = interaction.options.getInteger("count") ?? 1;
  const winners = await rerollGiveaway(interaction.client, g, count);
  if (!winners.length) {
    await interaction.editReply("There's no one left to draw. Everyone eligible has already won.");
    return;
  }
  await interaction.editReply(
    `Drew ${winners.length} new winner${winners.length > 1 ? "s" : ""}${winners.length < count ? ` (only ${winners.length} eligible left)` : ""}: ${messageLink(g)}`,
  );
}

async function list(interaction: Cached) {
  const running = activeGiveaways(interaction.guildId);
  if (!running.length) {
    await interaction.reply({ content: "No giveaways are running. Start one with `/giveaway start`.", flags: ephemeral });
    return;
  }
  const lines = running.map((g) => {
    const t = Math.floor(g.endsAt / 1000);
    const entries = entryCount(g.id);
    return `**[${g.prize}](${messageLink(g)})** in <#${g.channelId}>: ends <t:${t}:R>, ${entries} entr${entries === 1 ? "y" : "ies"}, ${g.winnerCount} winner${g.winnerCount > 1 ? "s" : ""}`;
  });
  const embed = new EmbedBuilder()
    .setColor(BRAND_COLOR)
    .setTitle(`Running giveaways (${running.length}/${MAX_ACTIVE})`)
    .setDescription(lines.join("\n"))
    .setFooter({ text: `Ended giveaways can be rerolled for ${Math.round(KEEP_ENDED / 86_400_000)} days.` });
  await interaction.reply({ embeds: [embed], flags: ephemeral });
}
