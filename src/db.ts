import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const dataDir = resolve(process.env.DATA_DIR || "data");
mkdirSync(dataDir, { recursive: true });

const db = new Database(join(dataDir, "giveaway.db"));
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS giveaways (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id         TEXT NOT NULL,
    channel_id       TEXT NOT NULL,
    message_id       TEXT,
    host_id          TEXT NOT NULL,
    prize            TEXT NOT NULL,
    description      TEXT,
    winner_count     INTEGER NOT NULL,
    required_role_id TEXT,
    ends_at          INTEGER NOT NULL,
    ended            INTEGER NOT NULL DEFAULT 0,
    winner_ids       TEXT,
    drawn_ids        TEXT NOT NULL DEFAULT '[]'
  );
  CREATE INDEX IF NOT EXISTS giveaways_due ON giveaways (ended, ends_at);
  CREATE INDEX IF NOT EXISTS giveaways_guild ON giveaways (guild_id);
  CREATE UNIQUE INDEX IF NOT EXISTS giveaways_message ON giveaways (message_id);

  CREATE TABLE IF NOT EXISTS entries (
    giveaway_id INTEGER NOT NULL REFERENCES giveaways(id) ON DELETE CASCADE,
    user_id     TEXT NOT NULL,
    PRIMARY KEY (giveaway_id, user_id)
  );
`);

interface Row {
  id: number;
  guild_id: string;
  channel_id: string;
  message_id: string | null;
  host_id: string;
  prize: string;
  description: string | null;
  winner_count: number;
  required_role_id: string | null;
  ends_at: number;
  ended: number;
  winner_ids: string | null;
  drawn_ids: string;
}

export interface Giveaway {
  id: number;
  guildId: string;
  channelId: string;
  messageId: string | null;
  hostId: string;
  prize: string;
  description: string | null;
  winnerCount: number;
  requiredRoleId: string | null;
  endsAt: number;
  ended: boolean;
  /** null until winners are drawn. */
  winnerIds: string[] | null;
  /** Everyone ever drawn (original draw and rerolls), so rerolls pick someone new. */
  drawnIds: string[];
}

function toGiveaway(r: Row): Giveaway {
  return {
    id: r.id,
    guildId: r.guild_id,
    channelId: r.channel_id,
    messageId: r.message_id,
    hostId: r.host_id,
    prize: r.prize,
    description: r.description,
    winnerCount: r.winner_count,
    requiredRoleId: r.required_role_id,
    endsAt: r.ends_at,
    ended: r.ended === 1,
    winnerIds: r.winner_ids === null ? null : (JSON.parse(r.winner_ids) as string[]),
    drawnIds: JSON.parse(r.drawn_ids) as string[],
  };
}

function one(sql: string, ...args: unknown[]): Giveaway | null {
  const row = db.prepare(sql).get(...args) as Row | undefined;
  return row ? toGiveaway(row) : null;
}

function many(sql: string, ...args: unknown[]): Giveaway[] {
  return (db.prepare(sql).all(...args) as Row[]).map(toGiveaway);
}

export interface NewGiveaway {
  guildId: string;
  channelId: string;
  hostId: string;
  prize: string;
  description: string | null;
  winnerCount: number;
  requiredRoleId: string | null;
  endsAt: number;
}

/** Creates the row before the message is posted, so the button can carry its id. */
export function createGiveaway(g: NewGiveaway): number {
  const info = db
    .prepare(
      `INSERT INTO giveaways (guild_id, channel_id, host_id, prize, description, winner_count, required_role_id, ends_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(g.guildId, g.channelId, g.hostId, g.prize, g.description, g.winnerCount, g.requiredRoleId, g.endsAt);
  return Number(info.lastInsertRowid);
}

export function attachMessage(id: number, messageId: string) {
  db.prepare(`UPDATE giveaways SET message_id = ? WHERE id = ?`).run(messageId, id);
}

export function deleteGiveaway(id: number) {
  db.prepare(`DELETE FROM giveaways WHERE id = ?`).run(id);
}

export function getGiveaway(id: number): Giveaway | null {
  return one(`SELECT * FROM giveaways WHERE id = ?`, id);
}

export function giveawayByMessage(guildId: string, messageId: string): Giveaway | null {
  return one(`SELECT * FROM giveaways WHERE guild_id = ? AND message_id = ?`, guildId, messageId);
}

export function activeGiveaways(guildId: string): Giveaway[] {
  return many(
    `SELECT * FROM giveaways WHERE guild_id = ? AND ended = 0 AND message_id IS NOT NULL ORDER BY ends_at`,
    guildId,
  );
}

export function countActive(guildId: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM giveaways WHERE guild_id = ? AND ended = 0`).get(guildId) as { n: number })
    .n;
}

/** Giveaways whose time is up but that haven't been announced yet. */
export function dueGiveaways(now: number): Giveaway[] {
  return many(`SELECT * FROM giveaways WHERE ended = 0 AND ends_at <= ? AND message_id IS NOT NULL`, now);
}

export function endNow(id: number, now: number) {
  db.prepare(`UPDATE giveaways SET ends_at = MIN(ends_at, ?) WHERE id = ? AND ended = 0`).run(now, id);
}

/** Stores the winners of a draw (or reroll) and adds them to the drawn list. */
export function saveWinners(id: number, winnerIds: string[]) {
  const g = getGiveaway(id);
  if (!g) return;
  const drawn = [...new Set([...g.drawnIds, ...winnerIds])];
  db.prepare(`UPDATE giveaways SET winner_ids = ?, drawn_ids = ? WHERE id = ?`).run(
    JSON.stringify(winnerIds),
    JSON.stringify(drawn),
    id,
  );
}

export function markEnded(id: number) {
  db.prepare(`UPDATE giveaways SET ended = 1 WHERE id = ?`).run(id);
}

/** Adds the entry. Returns false if the user had already entered. */
export function addEntry(giveawayId: number, userId: string): boolean {
  return db.prepare(`INSERT OR IGNORE INTO entries (giveaway_id, user_id) VALUES (?, ?)`).run(giveawayId, userId)
    .changes === 1;
}

/** Removes the entry. Returns false if the user hadn't entered. */
export function removeEntry(giveawayId: number, userId: string): boolean {
  return db.prepare(`DELETE FROM entries WHERE giveaway_id = ? AND user_id = ?`).run(giveawayId, userId).changes === 1;
}

export function entryCount(giveawayId: number): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM entries WHERE giveaway_id = ?`).get(giveawayId) as { n: number }).n;
}

export function entrants(giveawayId: number): string[] {
  return (db.prepare(`SELECT user_id FROM entries WHERE giveaway_id = ?`).all(giveawayId) as { user_id: string }[]).map(
    (r) => r.user_id,
  );
}

/** Ended giveaways are kept for rerolls, then deleted with their entries. Returns how many were deleted. */
export function pruneEnded(olderThan: number): number {
  return db.prepare(`DELETE FROM giveaways WHERE ended = 1 AND ends_at < ?`).run(olderThan).changes;
}

/** At startup: deletes giveaways whose message was never posted (the bot stopped mid-start). */
export function pruneUnposted(): number {
  return db.prepare(`DELETE FROM giveaways WHERE message_id IS NULL`).run().changes;
}

export function deleteChannelData(channelId: string): number {
  return db.prepare(`DELETE FROM giveaways WHERE channel_id = ?`).run(channelId).changes;
}

export function storedGuildIds(): string[] {
  return (db.prepare(`SELECT DISTINCT guild_id FROM giveaways`).all() as { guild_id: string }[]).map((r) => r.guild_id);
}

export function deleteGuildData(guildId: string) {
  db.prepare(`DELETE FROM giveaways WHERE guild_id = ?`).run(guildId);
}
