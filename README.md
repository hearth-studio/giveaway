<p align="center"><img src="assets/icon.png" width="96" alt="giveaway icon"></p>

<h1 align="center">giveaway</h1>

<p align="center">by <a href="https://github.com/hearth-studio">Hearth</a></p>

Run giveaways in your Discord server. Post one in a command, members press **🎉 Enter** to join, and winners are drawn fairly at random when time runs out. You can limit entry to a role, end early, and reroll if a winner doesn't claim.

**[Add giveaway to your server](https://discord.com/oauth2/authorize?client_id=1581713042620817633)**

Built with discord.js v14 and TypeScript.

## Run it

1. `npm install`
2. Copy the bot token (Developer Portal → Bot → Reset Token), then run `scripts/setup-env.sh` to write `.env`. Or copy `.env.example` to `.env` and fill it in by hand.
3. `npm run deploy` registers commands.
4. `npm run dev` starts the bot with auto-reload.

## Commands

| Command | What it does |
| --- | --- |
| `/giveaway start prize: duration:` | Post a giveaway. Optional `winners` (1-20), `required_role`, `description` and `channel`. |
| `/giveaway end message:` | End a giveaway early and draw the winners now. |
| `/giveaway reroll message:` | Draw new winners for an ended giveaway. Anyone who already won is skipped. Optional `count`. |
| `/giveaway list` | Show the giveaways running in the server. |
| `/help` | How it works. |

Starting, ending and rerolling need **Manage Server** or a role named **giveaways**. Anyone can enter and use `/giveaway list`.

- Durations look like `30m`, `2h`, `1d 12h` or `1w`, from 1 minute to 30 days.
- Press Enter to join. Pressing it again offers a Leave button.
- Winners are picked with a cryptographic random shuffle. Anyone who left the server or no longer has the required role is skipped.
- Giveaways survive restarts. If the bot was offline when one ended, it ends as soon as the bot is back.
- Up to 5 giveaways can run in a server at once.

## Data stored

For each giveaway: the server, channel and message it's in, who started it, the prize and description, the settings, and the user IDs of everyone who entered and won. Ended giveaways are deleted 7 days after they end (that's the reroll window). Everything for a server is deleted when giveaway is removed from it, and a channel's giveaways are deleted with the channel. Message content is never read.

## Permissions

View Channels, Send Messages, Embed Links and Read Message History in the channels where giveaways run. Gateway intents: Guilds only (no Message Content, no Server Members).

Invite scopes: `bot applications.commands`, permissions integer `84992`.
