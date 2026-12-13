import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  type ButtonInteraction,
} from "discord.js";
import { addEntry, entryCount, getGiveaway, removeEntry } from "../db.js";
import { scheduleRefresh } from "../giveaway.js";

function giveawayId(customId: string): number {
  return Number(customId.split(":")[2]);
}

/** gw:enter:<id>. Enters the member, or offers to take them out if they're already in. */
export async function handleEnter(interaction: ButtonInteraction) {
  if (!interaction.inCachedGuild()) return;
  const g = getGiveaway(giveawayId(interaction.customId));
  if (!g || g.guildId !== interaction.guildId) {
    await interaction.reply({ content: "This giveaway no longer exists.", flags: MessageFlags.Ephemeral });
    return;
  }
  if (g.ended || Date.now() >= g.endsAt) {
    await interaction.reply({ content: "This giveaway has ended.", flags: MessageFlags.Ephemeral });
    return;
  }
  if (g.requiredRoleId && !interaction.member.roles.cache.has(g.requiredRoleId)) {
    await interaction.reply({
      content: `You need the <@&${g.requiredRoleId}> role to enter this giveaway.`,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
    return;
  }

  if (addEntry(g.id, interaction.user.id)) {
    scheduleRefresh(interaction.client, g.id);
    await interaction.reply({
      content: `You're in! 🎉 Good luck. (${entryCount(g.id)} entr${entryCount(g.id) === 1 ? "y" : "ies"} so far)`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const leave = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`gw:leave:${g.id}`).setLabel("Leave giveaway").setStyle(ButtonStyle.Danger),
  );
  await interaction.reply({
    content: "You've already entered this giveaway.",
    components: [leave],
    flags: MessageFlags.Ephemeral,
  });
}

/** gw:leave:<id>, from the ephemeral reply above. */
export async function handleLeave(interaction: ButtonInteraction) {
  if (!interaction.inCachedGuild()) return;
  const g = getGiveaway(giveawayId(interaction.customId));
  if (!g || g.ended || Date.now() >= g.endsAt) {
    await interaction.update({ content: "This giveaway has already ended.", components: [] });
    return;
  }
  const left = removeEntry(g.id, interaction.user.id);
  if (left) scheduleRefresh(interaction.client, g.id);
  await interaction.update({
    content: left ? "You left the giveaway. Press Enter again if you change your mind." : "You weren't entered.",
    components: [],
  });
}
