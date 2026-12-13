import { randomInt } from "node:crypto";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  DiscordAPIError,
  EmbedBuilder,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  type Client,
  type Guild,
  type GuildMember,
  type GuildTextBasedChannel,
  type Message,
} from "discord.js";
import {
  entrants,
  entryCount,
  getGiveaway,
  markEnded,
  saveWinners,
  type Giveaway,
} from "./db.js";

export const BRAND_COLOR = 0xf5a623;
const ENDED_COLOR = 0x80848e;
export const MAX_ACTIVE = 5;
export const MAX_WINNERS = 20;
export const MAX_PRIZE = 200;
export const MAX_DESCRIPTION = 1000;
export const MIN_DURATION = 60_000;
export const MAX_DURATION = 30 * 86_400_000;
/** Ended giveaways can be rerolled for this long, then they're deleted. */
export const KEEP_ENDED = 7 * 86_400_000;
/** Members who manage giveaways without Manage Server have a role with this name. */
export const MANAGER_ROLE = "giveaways";

// ---------- durations ----------

const UNITS: Record<string, number> = {
  w: 604_800_000,
  d: 86_400_000,
  h: 3_600_000,
  m: 60_000,
  s: 1_000,
};

/** Parses "1h30m", "2d", "45 minutes", "1w 2d". Returns milliseconds, or null if it doesn't parse. */
export function parseDuration(input: string): number | null {
  const s = input.trim().toLowerCase();
  const part = /(\d+)\s*(weeks?|w|days?|d|hours?|hrs?|hr|h|minutes?|mins?|min|m|seconds?|secs?|sec|s)\s*,?\s*/y;
  let total = 0;
  let matched = 0;
  part.lastIndex = 0;
  while (part.lastIndex < s.length) {
    const m = part.exec(s);
    if (!m) return null;
    total += Number(m[1]) * UNITS[m[2][0]];
    matched++;
  }
  return matched ? total : null;
}

export function formatDuration(ms: number): string {
  const parts: string[] = [];
  let left = Math.round(ms / 60_000);
  for (const [unit, size] of [["d", 1440], ["h", 60], ["m", 1]] as const) {
    const n = Math.floor(left / size);
    if (n) parts.push(`${n}${unit}`);
    left -= n * size;
  }
  return parts.slice(0, 2).join(" ") || "<1m";
}

// ---------- permissions ----------

export function canManage(member: GuildMember): boolean {
  return (
    member.permissions.has(PermissionFlagsBits.ManageGuild) ||
    member.roles.cache.some((r) => r.name.toLowerCase() === MANAGER_ROLE)
  );
}

/** What the bot is missing to run a giveaway in this channel, or null. */
export function botProblem(channel: GuildTextBasedChannel): string | null {
  const me = channel.guild.members.me;
  const perms = me && channel.permissionsFor(me);
  if (!perms) return "I can't see that channel.";
  const needed: [bigint, string][] = [
    [PermissionFlagsBits.ViewChannel, "View Channel"],
    [PermissionFlagsBits.SendMessages, "Send Messages"],
    [PermissionFlagsBits.EmbedLinks, "Embed Links"],
    [PermissionFlagsBits.ReadMessageHistory, "Read Message History"],
  ];
  if (channel.isThread()) needed.push([PermissionFlagsBits.SendMessagesInThreads, "Send Messages in Threads"]);
  const missing = needed.filter(([flag]) => !perms.has(flag)).map(([, name]) => name);
  return missing.length ? `I need ${missing.map((m) => `**${m}**`).join(", ")} in ${channel}.` : null;
}

// ---------- message ----------

export function messageLink(g: Giveaway): string {
  return `https://discord.com/channels/${g.guildId}/${g.channelId}/${g.messageId}`;
}

function mentions(ids: string[]): string {
  return ids.map((id) => `<@${id}>`).join(", ");
}

export function giveawayEmbed(g: Giveaway, entries: number): EmbedBuilder {
  const t = Math.floor(g.endsAt / 1000);
  const lines: string[] = [];
  if (g.description) lines.push(g.description, "");
  if (g.ended) {
    lines.push(`Ended <t:${t}:R>`);
    lines.push(g.winnerIds?.length ? `**Winner${g.winnerIds.length > 1 ? "s" : ""}:** ${mentions(g.winnerIds)}` : "**No valid entries.**");
  } else {
    lines.push(`Ends <t:${t}:R> (<t:${t}:f>)`);
    lines.push(`**Winners:** ${g.winnerCount}`);
    if (g.requiredRoleId) lines.push(`**Required role:** <@&${g.requiredRoleId}>`);
  }
  lines.push(`**Hosted by:** <@${g.hostId}>`);
  lines.push(`**Entries:** ${entries}`);
  return new EmbedBuilder()
    .setColor(g.ended ? ENDED_COLOR : BRAND_COLOR)
    .setTitle(`🎉 ${g.prize}`)
    .setDescription(lines.join("\n"))
    .setFooter({ text: g.ended ? "Giveaway ended" : "Press Enter to join" })
    .setTimestamp(g.endsAt);
}

export function enterRow(g: Giveaway): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`gw:enter:${g.id}`)
      .setStyle(g.ended ? ButtonStyle.Secondary : ButtonStyle.Primary)
      .setEmoji("🎉")
      .setLabel(g.ended ? "Ended" : "Enter")
      .setDisabled(g.ended),
  );
}

export function giveawayMessage(g: Giveaway) {
  return { embeds: [giveawayEmbed(g, entryCount(g.id))], components: [enterRow(g)] };
}

// ---------- errors ----------

function apiCode(err: unknown): number | null {
  return err instanceof DiscordAPIError && typeof err.code === "number" ? err.code : null;
}

/** Errors that won't fix themselves by retrying: the channel or message is gone, or I lost access. */
export function isPermanent(err: unknown): boolean {
  const code = apiCode(err);
  return (
    code === RESTJSONErrorCodes.UnknownChannel ||
    code === RESTJSONErrorCodes.UnknownMessage ||
    code === RESTJSONErrorCodes.MissingAccess ||
    code === RESTJSONErrorCodes.MissingPermissions ||
    code === RESTJSONErrorCodes.UnknownGuild
  );
}

/** The giveaway's channel, or null if it was deleted or I can no longer see it. */
async function fetchChannel(client: Client, g: Giveaway): Promise<GuildTextBasedChannel | null> {
  try {
    const channel = await client.channels.fetch(g.channelId);
    return channel && !channel.isDMBased() && channel.isTextBased() ? channel : null;
  } catch (err) {
    if (isPermanent(err)) return null;
    throw err;
  }
}

/** Edits the giveaway message to match the database. Returns the message, or null if it was deleted. */
async function syncMessage(channel: GuildTextBasedChannel, g: Giveaway): Promise<Message | null> {
  if (!g.messageId) return null;
  try {
    return await channel.messages.edit(g.messageId, giveawayMessage(g));
  } catch (err) {
    if (apiCode(err) === RESTJSONErrorCodes.UnknownMessage) return null;
    throw err;
  }
}

// ---------- live entry count ----------

const refreshTimers = new Map<number, NodeJS.Timeout>();

/** Updates the entry count on the message, at most once every few seconds per giveaway. */
export function scheduleRefresh(client: Client, id: number) {
  if (refreshTimers.has(id)) return;
  refreshTimers.set(
    id,
    setTimeout(async () => {
      refreshTimers.delete(id);
      const g = getGiveaway(id);
      if (!g || g.ended || !g.messageId) return;
      try {
        const channel = await fetchChannel(client, g);
        if (channel) await syncMessage(channel, g);
      } catch (err) {
        if (!isPermanent(err)) console.error(`[refresh ${id}]`, err);
      }
    }, 4000),
  );
}

// ---------- drawing winners ----------

/** Fair random order (Fisher-Yates with a cryptographic RNG). */
function shuffle<T>(items: T[]): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Picks up to `count` winners from the entrants, skipping anyone in `exclude`, anyone who left the server,
 * and anyone who no longer has the required role.
 */
export async function drawWinners(guild: Guild, g: Giveaway, count: number, exclude: string[] = []): Promise<string[]> {
  const skip = new Set(exclude);
  const winners: string[] = [];
  for (const userId of shuffle(entrants(g.id).filter((id) => !skip.has(id)))) {
    if (winners.length >= count) break;
    let member: GuildMember;
    try {
      member = await guild.members.fetch(userId);
    } catch (err) {
      if (apiCode(err) === RESTJSONErrorCodes.UnknownMember || apiCode(err) === RESTJSONErrorCodes.UnknownUser) continue;
      throw err;
    }
    if (g.requiredRoleId && !member.roles.cache.has(g.requiredRoleId)) continue;
    winners.push(userId);
  }
  return winners;
}

// ---------- ending ----------

const busy = new Set<number>();

class GoneError extends Error {}

export function isBusy(id: number): boolean {
  return busy.has(id);
}

/**
 * Draws winners (once), updates the message and announces them. Safe to call again after a
 * temporary failure: the draw is saved first, so a retry announces the same winners.
 * Returns the giveaway as it ended, or null if it was already being ended.
 */
export async function finishGiveaway(client: Client, id: number): Promise<Giveaway | null> {
  if (busy.has(id)) return null;
  busy.add(id);
  try {
    let g = getGiveaway(id);
    if (!g || g.ended) return g;
    const guild = client.guilds.cache.get(g.guildId);
    if (!guild?.available) return null; // outage, or removed (GuildDelete cleans that up)

    if (g.winnerIds === null) {
      saveWinners(g.id, await drawWinners(guild, g, g.winnerCount));
      g = getGiveaway(id)!;
    }
    const ended: Giveaway = { ...g, ended: true };

    try {
      const channel = await fetchChannel(client, g);
      if (!channel) throw new GoneError();
      const message = await syncMessage(channel, ended);
      const winners = ended.winnerIds ?? [];
      const content = winners.length
        ? `🎉 Congratulations ${mentions(winners)}! You won **${g.prize}**.`
        : `The giveaway for **${g.prize}** ended with no valid entries, so there's no winner.`;
      const allowedMentions = { users: winners };
      if (message) await message.reply({ content, allowedMentions, failIfNotExists: false });
      else await channel.send({ content, allowedMentions });
    } catch (err) {
      if (!(err instanceof GoneError) && !isPermanent(err)) throw err; // try again on the next tick
      console.warn(`[end ${id}] couldn't announce (channel gone or no access); marking it ended anyway`);
    }
    markEnded(id);
    return ended;
  } finally {
    busy.delete(id);
  }
}

/** Draws new winners for an ended giveaway, skipping everyone drawn before. Returns them. */
export async function rerollGiveaway(client: Client, g: Giveaway, count: number): Promise<string[]> {
  const guild = await client.guilds.fetch(g.guildId);
  const winners = await drawWinners(guild, g, count, g.drawnIds);
  if (!winners.length) return winners;
  saveWinners(g.id, winners);
  const updated = getGiveaway(g.id)!;
  const channel = await fetchChannel(client, g);
  if (!channel) return winners; // saved; nowhere to announce
  const message = await syncMessage(channel, updated);
  const content = `🎉 New winner${winners.length > 1 ? "s" : ""}: ${mentions(winners)}! You won **${g.prize}**.`;
  const allowedMentions = { users: winners };
  if (message) await message.reply({ content, allowedMentions, failIfNotExists: false });
  else await channel.send({ content, allowedMentions });
  return winners;
}
