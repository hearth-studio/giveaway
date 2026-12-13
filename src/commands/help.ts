import { EmbedBuilder, MessageFlags, SlashCommandBuilder } from "discord.js";
import { BRAND_COLOR, MANAGER_ROLE, MAX_ACTIVE, MAX_WINNERS } from "../giveaway.js";
import type { Command } from "../types.js";

const command: Command = {
  data: new SlashCommandBuilder().setName("help").setDescription("How to use giveaway."),
  async execute(interaction) {
    const embed = new EmbedBuilder()
      .setColor(BRAND_COLOR)
      .setTitle("giveaway: run giveaways with a button")
      .setDescription(
        [
          `**\`/giveaway start prize: duration:\`** posts a giveaway. Optional: \`winners\` (up to ${MAX_WINNERS}), \`required_role\`, \`description\`, \`channel\`.`,
          "**`/giveaway end message:`** ends one early and draws the winners now.",
          "**`/giveaway reroll message:`** draws new winners for an ended giveaway (people who already won are skipped).",
          "**`/giveaway list`** shows what's running.",
          "",
          "Members press **🎉 Enter** to join. Pressing it again lets them leave.",
          "Durations look like `30m`, `2h`, `1d 12h` or `1w` (1 minute to 30 days).",
          `Winners are drawn at random. Anyone who left the server or lost the required role is skipped.`,
          "",
          `Starting, ending and rerolling need **Manage Server** or a role named **${MANAGER_ROLE}**. Up to ${MAX_ACTIVE} giveaways can run at once.`,
        ].join("\n"),
      );
    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  },
};

export default command;
