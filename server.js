/*
 * Copyright (C) 2026 Unique Apps. All rights reserved.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * UniqueStream Talk Room server
 * -----------------------------
 *  - REST API  (auth, rooms, chat history)      -> Express
 *  - Database  (Neon when configured; SQLite local fallback)
 *  - Realtime  (presence, chat, host controls)  -> WebSocket text frames (JSON)
 *  - Voice     (IMA-ADPCM 16 kHz mono frames)   -> WebSocket binary frames, relayed per room
 *
 * Voice frame wire format
 *   client -> server : [ payload ... ]                (server adds the sender uid)
 *   server -> client : [ uid : uint32 BE ][ payload ]
 */
'use strict';
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
require('dotenv').config();
const express = require('express');
const { WebSocketServer } = require('ws');
const Database = require('better-sqlite3');
const { Pool } = require('@neondatabase/serverless');
const { AccessToken, TrackSource, RoomServiceClient } = require('livekit-server-sdk');

const PORT = parseInt(process.env.PORT || '8080', 10);
const DB_PATH = process.env.DB_PATH || './data/talk.db';
const MAX_VOICE_FRAME = parseInt(process.env.MAX_VOICE_FRAME || '1200', 10);
const MAX_ROOM_MEMBERS = parseInt(process.env.MAX_ROOM_MEMBERS || '12', 10);
const YOUTUBE_CHAT_QUOTA_BUDGET = Math.max(100, parseInt(process.env.YOUTUBE_CHAT_QUOTA_BUDGET || '4000', 10));
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const DEFAULT_CONFIG = {
  adsEnabled: true, adsBanner: true, adsOpen: true, adsExit: true,
  adsRecorderBanner: true, adsRecordingStop: true,
  adsSplashSeconds: 4, adsHours: 4, adsEvery: 3, adsDuration: 3, adsCooldown: 15, adsDaily: 5,
  youtubeStreamListEnabled: process.env.YOUTUBE_STREAM_LIST !== 'false',
  youtubeChatEnabled: true,
  youtubeViewerStatsEnabled: true,
  youtubeChatPollIntervalMs: 30_000,
  youtubeViewerPollIntervalMs: 60_000,
  youtubeSubscriberStatsEnabled: true,
  youtubeSubscriberPollIntervalMs: 60_000,
  youtubeSubscriberOverlapMinutes: 60,
  youtubeStreamMinimumMs: 0,
  youtubeReconnectGapMs: 0,
  youtubeShortStreamMs: 2000,
  youtubeDiagnostics: true,
  youtubeSubscriberNamesMinutes: 5,
  youtubeStreamRetryMinutes: 5,
  youtubeQuotaRetryMinutes: 1,
  youtubeChatBackoffMinutes: 10,
  youtubeSubscriberBackoffMinutes: 15,
  youtubeQuietChat: [[1,20],[2,30],[5,45],[10,60]],
  youtubeSubscriberPollUnits: 1,
  youtubeChatQuotaBudget: YOUTUBE_CHAT_QUOTA_BUDGET,
  youtubeChatPollUnits: 5,
  youtubeChatSendUnits: 20,
  youtubeViewerPollUnits: 1,
  talkRoomsEnabled: true,
  maxRoomMembers: MAX_ROOM_MEMBERS,
  chatRateLimitCount: 10,
  chatRateLimitWindowMs: 10_000,
  maxVoiceFrameBytes: MAX_VOICE_FRAME,
  disconnectGraceMs: 60_000,
  emptyRoomAutoCloseMinutes: 10,
  noDataWarningEnabled: true,
  noDataStallSeconds: 6,
};
let runtimeConfig = { ...DEFAULT_CONFIG };
let runtimeConfigUpdatedAt = Date.now();
const NEON_DATABASE_URL = process.env.NEON_DATABASE_URL || '';
const LIVEKIT_URL = process.env.LIVEKIT_URL || '';
const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY || '';
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET || '';
let googleOAuthFile = {};
if (process.env.GOOGLE_OAUTH_CLIENT_FILE) {
  try { googleOAuthFile = JSON.parse(fs.readFileSync(process.env.GOOGLE_OAUTH_CLIENT_FILE, 'utf8')).web || {}; }
  catch (e) { console.error('Google OAuth client file could not be read:', e.message); }
}
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || googleOAuthFile.client_id || '';
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || googleOAuthFile.client_secret || '';
const GOOGLE_REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI || '';
const GOOGLE_APP_REDIRECT_URI = process.env.GOOGLE_APP_REDIRECT_URI || 'uniquestream://youtube-connected';
const YOUTUBE_TOKEN_ENCRYPTION_KEY = process.env.YOUTUBE_TOKEN_ENCRYPTION_KEY || '';
const neonSql = NEON_DATABASE_URL ? (() => {
  const pool = new Pool({ connectionString: NEON_DATABASE_URL });
  return { pool, query: async (text, params = []) => (await pool.query(text, params)).rows };
})() : null;
let neonReady = Promise.resolve();

// ---------------------------------------------------------------- database
let db = null;
let q = {};
if (!neonSql) {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT, google_sub TEXT UNIQUE,
  avatar TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS youtube_quota_usage (
  quota_day TEXT PRIMARY KEY, units INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS rooms (
  code TEXT PRIMARY KEY, name TEXT NOT NULL, topic TEXT DEFAULT '', host_id TEXT NOT NULL,
  is_public INTEGER DEFAULT 0, open_mic INTEGER DEFAULT 1, locked INTEGER DEFAULT 0,
  max_members INTEGER DEFAULT 8, created_at INTEGER NOT NULL, closed_at INTEGER
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, room_code TEXT NOT NULL, user_id TEXT NOT NULL,
  name TEXT NOT NULL, text TEXT NOT NULL, ts INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS youtube_credentials (
  user_id TEXT PRIMARY KEY, refresh_token TEXT NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS app_config (
  key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_code, id);
  `);
  if (!db.pragma('table_info(sessions)').some(c => c.name === 'last_active_at'))
    db.exec('ALTER TABLE sessions ADD COLUMN last_active_at INTEGER');
  db.exec('CREATE INDEX IF NOT EXISTS session_activity ON sessions(last_active_at)');
  q = {
  userById: db.prepare('SELECT * FROM users WHERE id = ?'),
  userByGoogle: db.prepare('SELECT * FROM users WHERE google_sub = ?'),
  insertUser: db.prepare('INSERT INTO users (id, name, email, google_sub, avatar, created_at) VALUES (?,?,?,?,?,?)'),
  updateUser: db.prepare('UPDATE users SET name = ?, avatar = COALESCE(?, avatar), email = COALESCE(?, email) WHERE id = ?'),
  updateProfile: db.prepare('UPDATE users SET name = ?, avatar = ? WHERE id = ?'),
  insertSession: db.prepare('INSERT INTO sessions (token, user_id, created_at,last_active_at) VALUES (?,?,?,?)'),
  sessionUser: db.prepare('SELECT u.*, COALESCE(s.last_active_at,s.created_at) AS session_created_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?'),
  insertRoom: db.prepare('INSERT INTO rooms (code, name, topic, host_id, is_public, open_mic, max_members, created_at) VALUES (?,?,?,?,?,?,?,?)'),
  roomByCode: db.prepare('SELECT * FROM rooms WHERE code = ? AND closed_at IS NULL'),
  ownedRooms: db.prepare('SELECT * FROM rooms WHERE host_id = ? AND closed_at IS NULL ORDER BY created_at DESC LIMIT 50'),
  setLocked: db.prepare('UPDATE rooms SET locked = ? WHERE code = ?'),
  insertMsg: db.prepare('INSERT INTO messages (room_code, user_id, name, text, ts) VALUES (?,?,?,?,?)'),
    recentMsgs: db.prepare('SELECT * FROM (SELECT * FROM messages WHERE room_code = ? ORDER BY id DESC LIMIT ?) ORDER BY id ASC'),
    quotaUsage: db.prepare('SELECT units FROM youtube_quota_usage WHERE quota_day = ?'),
    quotaInsert: db.prepare('INSERT INTO youtube_quota_usage (quota_day, units) VALUES (?,?)'),
    quotaUpdate: db.prepare('UPDATE youtube_quota_usage SET units = ? WHERE quota_day = ?'),
    getConfig: db.prepare('SELECT value, updated_at FROM app_config WHERE key = ?'),
    saveConfig: db.prepare('INSERT INTO app_config (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at'),
  };
}

// ---------------------------------------------------------------- helpers
const now = () => Date.now();
const newToken = () => crypto.randomBytes(24).toString('hex');
const clean = (s, max) => String(s || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
async function newRoomCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let tries = 0; tries < 20; tries++) {
    let c = '';
    for (let i = 0; i < 6; i++) c += alphabet[crypto.randomInt(alphabet.length)];
    if (!(await roomByCode(c))) return c;
  }
  throw new Error('could not allocate room code');
}
const publicUser = (u) => ({ id: u.id, name: u.name, avatar: u.avatar || '' });

if (neonSql) {
  neonReady = (async () => {
    await neonSql.query(`CREATE TABLE IF NOT EXISTS talk_users (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT, google_sub TEXT UNIQUE,
      avatar TEXT, created_at BIGINT NOT NULL
    )`);
    await neonSql.query(`CREATE TABLE IF NOT EXISTS talk_sessions (
      token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES talk_users(id), created_at BIGINT NOT NULL
    )`);
    await neonSql.query('ALTER TABLE talk_sessions ADD COLUMN IF NOT EXISTS last_active_at BIGINT');
    await neonSql.query('CREATE INDEX IF NOT EXISTS talk_sessions_activity ON talk_sessions(last_active_at)');
    await neonSql.query(`CREATE TABLE IF NOT EXISTS youtube_quota_usage (
      quota_day TEXT PRIMARY KEY, units INTEGER NOT NULL
    )`);
    await neonSql.query(`CREATE TABLE IF NOT EXISTS talk_rooms (
    code TEXT PRIMARY KEY, name TEXT NOT NULL, topic TEXT NOT NULL DEFAULT '',
    host_id TEXT NOT NULL, is_public BOOLEAN NOT NULL DEFAULT FALSE,
    open_mic BOOLEAN NOT NULL DEFAULT TRUE, locked BOOLEAN NOT NULL DEFAULT FALSE,
    max_members INTEGER NOT NULL, created_at BIGINT NOT NULL, closed_at BIGINT
    )`);
    await neonSql.query(`CREATE TABLE IF NOT EXISTS talk_messages (
    id BIGSERIAL PRIMARY KEY, room_code TEXT NOT NULL, user_id TEXT NOT NULL,
    name TEXT NOT NULL, text TEXT NOT NULL, ts BIGINT NOT NULL
    )`);
    await neonSql.query('CREATE INDEX IF NOT EXISTS talk_messages_room_id ON talk_messages(room_code,id)');
    await neonSql.query(`CREATE TABLE IF NOT EXISTS youtube_credentials (
      user_id TEXT PRIMARY KEY REFERENCES talk_users(id), refresh_token TEXT NOT NULL, updated_at BIGINT NOT NULL
    )`);
    await neonSql.query(`CREATE TABLE IF NOT EXISTS app_config (
      key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at BIGINT NOT NULL
    )`);
  })().catch((e) => { console.error('Neon schema init failed:', e.message); throw e; });
}

function sanitizeConfig(raw) {
  const num = (v, min, max, fallback) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(Math.max(Math.round(n), min), max) : fallback;
  };
  const bool = (v, fallback) => (typeof v === 'boolean' ? v : fallback);
  return {
    adsEnabled: bool(raw?.adsEnabled, runtimeConfig.adsEnabled),
    adsBanner: bool(raw?.adsBanner, runtimeConfig.adsBanner),
    adsOpen: bool(raw?.adsOpen, runtimeConfig.adsOpen),
    adsRecorderBanner: bool(raw?.adsRecorderBanner, runtimeConfig.adsRecorderBanner),
    adsRecordingStop: bool(raw?.adsRecordingStop, runtimeConfig.adsRecordingStop),
    adsExit: bool(raw?.adsExit, runtimeConfig.adsExit),
    adsSplashSeconds: num(raw?.adsSplashSeconds, 0, 5, runtimeConfig.adsSplashSeconds),
    adsHours: num(raw?.adsHours, 0, 24, runtimeConfig.adsHours),
    adsEvery: num(raw?.adsEvery, 1, 20, runtimeConfig.adsEvery),
    adsDuration: num(raw?.adsDuration, 0, 60, runtimeConfig.adsDuration),
    adsCooldown: num(raw?.adsCooldown, 0, 120, runtimeConfig.adsCooldown),
    adsDaily: num(raw?.adsDaily, 1, 30, runtimeConfig.adsDaily),
    youtubeStreamListEnabled: DEFAULT_CONFIG.youtubeStreamListEnabled && bool(raw?.youtubeStreamListEnabled,runtimeConfig.youtubeStreamListEnabled),
    youtubeChatEnabled: bool(raw?.youtubeChatEnabled, runtimeConfig.youtubeChatEnabled),
    youtubeViewerStatsEnabled: bool(raw?.youtubeViewerStatsEnabled, runtimeConfig.youtubeViewerStatsEnabled),
    youtubeChatPollIntervalMs: num(raw?.youtubeChatPollIntervalMs, 5_000, 300_000, runtimeConfig.youtubeChatPollIntervalMs),
    youtubeSubscriberStatsEnabled: bool(raw?.youtubeSubscriberStatsEnabled, runtimeConfig.youtubeSubscriberStatsEnabled),
    youtubeSubscriberPollIntervalMs: num(raw?.youtubeSubscriberPollIntervalMs, 10000, 300000, runtimeConfig.youtubeSubscriberPollIntervalMs),
    youtubeSubscriberOverlapMinutes: num(raw?.youtubeSubscriberOverlapMinutes,1,60,runtimeConfig.youtubeSubscriberOverlapMinutes),
    youtubeStreamMinimumMs: num(raw?.youtubeStreamMinimumMs,0,300000,runtimeConfig.youtubeStreamMinimumMs),
    youtubeReconnectGapMs: num(raw?.youtubeReconnectGapMs,0,60000,runtimeConfig.youtubeReconnectGapMs),
    youtubeShortStreamMs: num(raw?.youtubeShortStreamMs,500,5000,runtimeConfig.youtubeShortStreamMs),
    youtubeDiagnostics: true,
    youtubeSubscriberNamesMinutes: num(raw?.youtubeSubscriberNamesMinutes, 0, 60, runtimeConfig.youtubeSubscriberNamesMinutes),
    youtubeStreamRetryMinutes: num(raw?.youtubeStreamRetryMinutes, 1, 60, runtimeConfig.youtubeStreamRetryMinutes),
    youtubeQuotaRetryMinutes: num(raw?.youtubeQuotaRetryMinutes, 1, 60, runtimeConfig.youtubeQuotaRetryMinutes),
    youtubeChatBackoffMinutes: num(raw?.youtubeChatBackoffMinutes, 1, 60, runtimeConfig.youtubeChatBackoffMinutes),
    youtubeSubscriberBackoffMinutes: num(raw?.youtubeSubscriberBackoffMinutes, 1, 60, runtimeConfig.youtubeSubscriberBackoffMinutes),
    youtubeQuietChat: runtimeConfig.youtubeQuietChat.map(([minutes, seconds], index) => {
      const row = raw?.youtubeQuietChat?.[index];
      return [num(row?.[0], 1, 60, minutes), num(row?.[1], 5, 300, seconds)];
    }),
    youtubeSubscriberPollUnits: num(raw?.youtubeSubscriberPollUnits, 1, 50, runtimeConfig.youtubeSubscriberPollUnits),
    youtubeViewerPollIntervalMs: num(raw?.youtubeViewerPollIntervalMs, 10_000, 300_000, runtimeConfig.youtubeViewerPollIntervalMs),
    youtubeChatQuotaBudget: num(raw?.youtubeChatQuotaBudget, 100, 10_000_000, runtimeConfig.youtubeChatQuotaBudget),
    youtubeChatPollUnits: num(raw?.youtubeChatPollUnits, 5, 100, runtimeConfig.youtubeChatPollUnits),
    youtubeChatSendUnits: num(raw?.youtubeChatSendUnits, 20, 200, runtimeConfig.youtubeChatSendUnits),
    youtubeViewerPollUnits: num(raw?.youtubeViewerPollUnits, 1, 50, runtimeConfig.youtubeViewerPollUnits),
    talkRoomsEnabled: bool(raw?.talkRoomsEnabled, runtimeConfig.talkRoomsEnabled),
    maxRoomMembers: num(raw?.maxRoomMembers, 2, 50, runtimeConfig.maxRoomMembers),
    chatRateLimitCount: num(raw?.chatRateLimitCount, 1, 60, runtimeConfig.chatRateLimitCount),
    chatRateLimitWindowMs: num(raw?.chatRateLimitWindowMs, 1_000, 60_000, runtimeConfig.chatRateLimitWindowMs),
    maxVoiceFrameBytes: num(raw?.maxVoiceFrameBytes, 256, 8192, runtimeConfig.maxVoiceFrameBytes),
    disconnectGraceMs: num(raw?.disconnectGraceMs, 5_000, 300_000, runtimeConfig.disconnectGraceMs),
    emptyRoomAutoCloseMinutes: num(raw?.emptyRoomAutoCloseMinutes, 0, 120, runtimeConfig.emptyRoomAutoCloseMinutes),
    noDataWarningEnabled: bool(raw?.noDataWarningEnabled, runtimeConfig.noDataWarningEnabled),
    noDataStallSeconds: num(raw?.noDataStallSeconds, 3, 30, runtimeConfig.noDataStallSeconds),
  };
}

async function loadRuntimeConfig() {
  try {
    let row = null;
    if (neonSql) {
      await neonReady;
      row = (await neonSql.query('SELECT value, updated_at FROM app_config WHERE key = $1', ['runtime']))[0] || null;
    } else {
      row = q.getConfig.get('runtime') || null;
    }
    if (row?.value) {
      runtimeConfig = sanitizeConfig(JSON.parse(row.value));
      runtimeConfigUpdatedAt = Number(row.updated_at || now());
    }
  } catch (e) {
    console.warn('Could not load saved runtime config, using defaults:', e.message);
  }
}

async function saveRuntimeConfig(nextConfig) {
  const sanitized = sanitizeConfig(nextConfig);
  const ts = now();
  const json = JSON.stringify(sanitized);
  if (neonSql) {
    await neonReady;
    await neonSql.query(
      `INSERT INTO app_config (key, value, updated_at) VALUES ($1,$2,$3)
       ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=EXCLUDED.updated_at`,
      ['runtime', json, ts]
    );
  } else {
    q.saveConfig.run('runtime', json, ts);
  }
  runtimeConfig = sanitized;
  runtimeConfigUpdatedAt = ts;
  return sanitized;
}

async function getYoutubeQuotaUsed(day = pacificQuotaDay()) {
  if (neonSql) {
    await neonReady;
    const rows = await neonSql.query('SELECT units FROM youtube_quota_usage WHERE quota_day = $1', [day]);
    return Number(rows[0]?.units || 0);
  }
  return Number(q.quotaUsage.get(day)?.units || 0);
}

async function userById(id) {
  if (neonSql) { await neonReady; return (await neonSql.query('SELECT * FROM talk_users WHERE id=$1', [id]))[0] || null; }
  return q.userById.get(id) || null;
}
async function userByGoogle(sub) {
  if (neonSql) { await neonReady; return (await neonSql.query('SELECT * FROM talk_users WHERE google_sub=$1', [sub]))[0] || null; }
  return q.userByGoogle.get(sub) || null;
}
async function saveUser(user) {
  if (neonSql) {
    await neonReady;
    const values = [user.id, user.name, user.email || null, user.google_sub || null, user.avatar || null, user.created_at || now()];
    const conflict = user.google_sub ? 'google_sub' : 'id';
    await neonSql.query(
      `INSERT INTO talk_users (id,name,email,google_sub,avatar,created_at) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (${conflict}) DO UPDATE SET name=EXCLUDED.name, email=COALESCE(EXCLUDED.email,talk_users.email),
       avatar=COALESCE(EXCLUDED.avatar,talk_users.avatar)`, values
    );
    return user.google_sub ? userByGoogle(user.google_sub) : userById(user.id);
  }
  if (q.userById.get(user.id)) {
    q.updateUser.run(user.name, user.avatar || null, user.email || null, user.id);
    return q.userById.get(user.id);
  }
  q.insertUser.run(user.id, user.name, user.email || null, user.google_sub || null, user.avatar || null, user.created_at || now());
  return q.userById.get(user.id);
}
async function sessionUser(token) {
  const time = now();
  const validAfter = time - SESSION_MAX_AGE_MS;
  await neonReady;
  const row = neonSql ? (await neonSql.query(
    `SELECT u.*,COALESCE(s.last_active_at,s.created_at) AS session_created_at
     FROM talk_sessions s JOIN talk_users u ON u.id=s.user_id WHERE s.token=$1`, [token]
  ))[0] : q.sessionUser.get(token);
  if (!row || Number(row.session_created_at) < validAfter) return null;
  // Bound write volume during chat polling. Touch only a session that still exists.
  if (Number(row.session_created_at) <= time - 3600000) {
    if (neonSql) await neonSql.query('UPDATE talk_sessions SET last_active_at=$1 WHERE token=$2 AND COALESCE(last_active_at,created_at)<=$3',[time,token,time-3600000]);
    else db.prepare('UPDATE sessions SET last_active_at=? WHERE token=?').run(time, token);
  }
  return row;
}

const cleanup = { rooms:0, messages:0, sessions:0, last:0 };
async function purgeClosed(code) {
  // Lock the same room row as chat inserts. No late insert can survive the commit.
  let rooms, messages;
  if (neonSql) {
    const client = await neonSql.pool.connect();
    try {
      await client.query('BEGIN');
      const matched = await client.query('SELECT code FROM talk_rooms WHERE ' +
        (code ? 'code=$1' : 'closed_at IS NOT NULL') + ' FOR UPDATE', code ? [code] : []);
      const codes = matched.rows.map(r => r.code);
      rooms = codes.length;
      messages = 0;
      if (rooms) {
        messages = (await client.query('DELETE FROM talk_messages WHERE room_code=ANY($1::text[])',[codes])).rowCount;
        await client.query('DELETE FROM talk_rooms WHERE code=ANY($1::text[])',[codes]);
      }
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK'); throw e; }
    finally { client.release(); }
  } else db.transaction(() => {
    const where = code ? 'code=?' : 'closed_at IS NOT NULL';
    const args = code ? [code] : [];
    messages = db.prepare('DELETE FROM messages WHERE room_code IN (SELECT code FROM rooms WHERE '+where+')').run(...args).changes;
    rooms = db.prepare('DELETE FROM rooms WHERE '+where).run(...args).changes;
  })();
  cleanup.rooms += rooms;
  cleanup.messages += messages;
  cleanup.last = now();
}

async function maintainSessions(migrate=false) {
  const time = now(), cutoff = time - SESSION_MAX_AGE_MS;
  // Give currently valid legacy sessions a full activity window without reviving expired tokens.
  if (neonSql) {
    if (migrate) await neonSql.query('UPDATE talk_sessions SET last_active_at=$1 WHERE last_active_at IS NULL AND created_at >= $2',[time,cutoff]);
    cleanup.sessions += (await neonSql.pool.query('DELETE FROM talk_sessions WHERE COALESCE(last_active_at,created_at)<$1',[cutoff])).rowCount;
  } else {
    if (migrate) db.prepare('UPDATE sessions SET last_active_at=? WHERE last_active_at IS NULL AND created_at>=?').run(time,cutoff);
    cleanup.sessions += db.prepare('DELETE FROM sessions WHERE COALESCE(last_active_at,created_at)<?').run(cutoff).changes;
  }
  cleanup.last = time;
}

const pacificDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit'
});
function pacificQuotaDay(ms = Date.now()) { return pacificDate.format(ms); }
// Find the first millisecond of the next Pacific date, including 23/25-hour days.
function nextPacificMidnight(ms = Date.now()) {
  const day = pacificQuotaDay(ms);
  let lo = ms, hi = ms + 26 * 3600000;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (pacificQuotaDay(mid) === day) lo = mid;
    else hi = mid;
  }
  return hi;
}
const reserveBatch = require('./fairQuota').createReservations(commitQuota, getYoutubeQuotaUsed);
async function reserveYoutubeQuota(kind, count, actor) {
  const cfg = runtimeConfig;
  const cost = {
    chat_send: cfg.youtubeChatSendUnits * count,
    chat_poll: cfg.youtubeChatEnabled && cfg.youtubeChatPollUnits,
    chat_lookup: cfg.youtubeChatEnabled && 1,
    viewer_poll: cfg.youtubeViewerStatsEnabled && cfg.youtubeViewerPollUnits,
    subscriber_names: cfg.youtubeSubscriberStatsEnabled && cfg.youtubeSubscriberNamesMinutes > 0 && 1,
    subscriber_poll: cfg.youtubeSubscriberStatsEnabled && cfg.youtubeSubscriberPollUnits,
  }[kind] ?? usage.costs[kind];
  if (!Number.isInteger(cost) || cost < 1) return false;
  // Keep the last fifth of the shared allowance for chat while chat is enabled.
  const stats = kind === 'subscriber_names' || kind === 'viewer_poll' || kind === 'subscriber_poll';
  // Preserve end-of-broadcast status checks and transitions when close to the cap.
  const essential = ['liveBroadcasts.transition','liveBroadcasts.list','liveStreams.list'].includes(kind);
  const fraction = essential ? 1 : stats && cfg.youtubeChatEnabled ? 0.8 :
    ['liveBroadcasts.insert','liveStreams.insert','thumbnails.set','videos.update'].includes(kind) ? 0.95 : 0.98;
  const budget = Math.floor(cfg.youtubeChatQuotaBudget * fraction);
  if (cost > budget) return false;
  return reserveBatch(actor, pacificQuotaDay(), cost, budget, essential);
}

async function commitQuota(day, cost, budget) {
  if (neonSql) {
    await neonReady;
    const rows = await neonSql.query(
      `INSERT INTO youtube_quota_usage (quota_day,units) VALUES ($1,$2)
       ON CONFLICT (quota_day) DO UPDATE SET units=youtube_quota_usage.units + EXCLUDED.units
       WHERE youtube_quota_usage.units + EXCLUDED.units <= $3 RETURNING units`,
      [day, cost, budget]
    );
    return rows.length ? Number(rows[0].units) : false;
  }
  return db.transaction(() => {
    const row = q.quotaUsage.get(day);
    const used = Number(row?.units || 0);
    if (used + cost > budget) return false;
    if (row) q.quotaUpdate.run(used + cost, day);
    else q.quotaInsert.run(day, cost);
    return used+cost;
  })();
}

async function roomByCode(code) {
  if (neonSql) { await neonReady; return (await neonSql.query(
    'SELECT * FROM talk_rooms WHERE code = $1 AND closed_at IS NULL', [code]
  ))[0] || null; }
  return q.roomByCode.get(code) || null;
}

async function listOwnedRooms(userId) {
  if (neonSql) { await neonReady; return neonSql.query(
    'SELECT * FROM talk_rooms WHERE host_id = $1 AND closed_at IS NULL ORDER BY created_at DESC LIMIT 50', [userId]
  ); }
  return q.ownedRooms.all(userId);
}

async function listMessages(code, limit) {
  if (neonSql) { await neonReady; return neonSql.query(
    'SELECT id, room_code, user_id, name, text, ts FROM talk_messages WHERE room_code = $1 ORDER BY id DESC LIMIT $2',
    [code, limit]
  ).then((rows) => rows.reverse()); }
  return q.recentMsgs.all(code, limit);
}

async function insertRoomRecord(room) {
  if (neonSql) {
    await neonReady;
    await neonSql.query(
      `INSERT INTO talk_rooms (code,name,topic,host_id,is_public,open_mic,max_members,created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [room.code, room.name, room.topic, room.host_id, !!room.is_public, !!room.open_mic, room.max_members, room.created_at]
    );
    return roomByCode(room.code);
  }
  q.insertRoom.run(room.code, room.name, room.topic, room.host_id, room.is_public, room.open_mic, room.max_members, room.created_at);
  return q.roomByCode.get(room.code);
}

async function updateRoom(code, column, value) {
  if (neonSql) {
    await neonReady;
    if (column === 'locked') await neonSql.query('UPDATE talk_rooms SET locked=$1 WHERE code=$2', [!!value, code]);
    else if (column === 'host_id') await neonSql.query('UPDATE talk_rooms SET host_id=$1 WHERE code=$2', [value, code]);
    return;
  }
  if (column === 'locked') q.setLocked.run(value ? 1 : 0, code);
  else if (column === 'host_id') db.prepare('UPDATE rooms SET host_id = ? WHERE code = ?').run(value, code);
}

async function persistSession(token, userId, createdAt) {
  if (neonSql) {
    await neonReady;
    await neonSql.query('INSERT INTO talk_sessions (token,user_id,created_at,last_active_at) VALUES ($1,$2,$3,$3)', [token, userId, createdAt]);
  } else q.insertSession.run(token, userId, createdAt, createdAt);
}

async function insertMessage(code, user, text, ts) {
  if (neonSql) {
    await neonReady;
    const rows = await neonSql.query(
      'INSERT INTO talk_messages (room_code,user_id,name,text,ts) SELECT code,$2,$3,$4,$5 FROM talk_rooms WHERE code=$1 AND closed_at IS NULL FOR KEY SHARE RETURNING id',
      [code, user.id, user.name, text, ts]
    );
    if (!rows.length) throw Error("Room closed");
    return Number(rows[0].id);
  }
  if (!q.roomByCode.get(code)) throw Error("Room closed");
  return Number(q.insertMsg.run(code, user.id, user.name, text, ts).lastInsertRowid);
}

// live rooms: code -> { members: Map<userId, Member>, nextUid }
const live = new Map();
const emptyRoomsSince = new Map();
const pendingYoutubeOAuth = new Map();
function liveRoom(code) {
  if (!live.has(code)) live.set(code, { members: new Map(), nextUid: 1 });
  return live.get(code);
}
function roomDto(r) {
  const lr = live.get(r.code);
  return {
    code: r.code, name: r.name, topic: r.topic, hostId: r.host_id,
    isPublic: false, openMic: !!r.open_mic, locked: !!r.locked,
    maxMembers: r.max_members, members: lr ? lr.members.size : 0, createdAt: r.created_at,
  };
}
function avatarVersion(avatar) {
  return avatar ? crypto.createHash('sha256').update(avatar).digest('hex') : '';
}
function avatarFields(user, compact) {
  return compact ? {avatarVersion:avatarVersion(user.avatar)} : {avatar:user.avatar || ''};
}
const memberDto = (m, compact) => ({
  id: m.user.id, uid: m.uid, name: m.user.name, ...avatarFields(m.user, compact),
  role: m.role, muted: m.muted, hostMuted: !!m.hostMuted, hand: m.hand,
});

// ---------------------------------------------------------------- REST
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '128kb' }));
const httpRateBuckets = new Map();
function rateLimit(max, windowMs, byAccount=false) {
  return (req, res, next) => {
    const key = `${byAccount ? 'actor/'+req.user.id : req.ip || req.socket.remoteAddress}:${req.baseUrl}${req.path}`;
    const time = now();
    let bucket = httpRateBuckets.get(key);
    if (!bucket || time >= bucket.until) bucket = { count: 0, until: time + windowMs };
    bucket.count++;
    httpRateBuckets.set(key, bucket);
    if (bucket.count > max && req.path === '/api/youtube/quota/reserve')
      return res.json({allowed:false, reason:'rate_limit'});
    if (bucket.count > max) return res.status(429).json({ error: 'too many requests; try again shortly' });
    next();
  };
}
app.use('/api', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
app.use('/api/auth', rateLimit(30, 60_000));
app.get('/health', (_req, res) => res.json({ ok: true, rooms: live.size, time: now() }));
app.get('/health/ready', async (_req, res) => {
  try {
    if (neonSql) {
      await neonReady;
      await neonSql.query('SELECT 1');
    } else {
      db.prepare('SELECT 1').get();
    }
    res.json({ ok: true, database: 'ready', time: now() });
  } catch (error) {
    console.error('readiness check failed:', error.message);
    res.status(503).json({ ok: false, database: 'unavailable' });
  }
});

app.post('/api/youtube/quota/reserve', rateLimit(12000, 60_000), auth, rateLimit(120, 60_000, true), async (req, res) => {
  try {
    const kind = clean(req.body?.kind, 48);
    // Older clients must stop here, before dispatching an action to YouTube.
    if (kind.startsWith('liveChat') && !Object.hasOwn(usage.costs, kind)) {
      return res.json({allowed:false, reason:'unsupported_operation'});
    }
    if (!Object.hasOwn(usage.costs,kind) && kind !== 'chat_poll' && kind !== 'chat_send' && kind !== 'viewer_poll' && kind !== 'subscriber_names' && kind !== 'subscriber_poll' && kind !== 'chat_lookup') {
      return res.status(400).json({ error: 'invalid quota operation' });
    }
    const count = kind === 'chat_send' ? (req.body.count ?? 1) : 1;
    if (!Number.isSafeInteger(count) || count < 1) return res.status(400).json({ error: 'invalid chunk count' });
    const total = await reserveYoutubeQuota(kind, count, req.user.id);
    res.json({
      allowed: total!==false,
      minChatMs: total>=runtimeConfig.youtubeChatQuotaBudget*0.90 ? 30000 : 0,
      day: pacificQuotaDay(),
      budgetUnits: runtimeConfig.youtubeChatQuotaBudget,
      chatTiming: true,
      config: req.body.configVersion === runtimeConfigUpdatedAt ? undefined : runtimeConfig,
      updatedAt: runtimeConfigUpdatedAt,
    });
  } catch (error) {
    console.error('YouTube quota reservation failed:', error.message);
    res.status(503).json({ error: 'quota reservation unavailable' });
  }
});

app.get('/api/config', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ config: runtimeConfig, updatedAt: runtimeConfigUpdatedAt });
});

// One Render instance. Sessions intentionally end on process restart.
const adminSessions = new Map();
const sessionLife = 15 * 60 * 1000;
function sessionId(req) {
  return /(?:^|;\s*)us_admin=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
}
function cookieOptions(req) {
  return { path:'/api/admin', httpOnly:true, sameSite:'strict',
    secure:req.secure || !['localhost','127.0.0.1','::1','[::1]'].includes(req.hostname) };
}
app.use('/api/admin', (req,res,next) => {
  if (req.get('X-US-Admin') !== '1' || (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin'))
    return res.status(403).json({error:'Use the admin console.'});
  next();
});
app.post('/api/admin/session', rateLimit(8,60000), (req,res) => {
  if (!ADMIN_PASSWORD) return res.status(503).json({error:'Admin access is not configured.'});
  const digest = value => crypto.createHash('sha256').update(value).digest();
  if (typeof req.body?.password !== 'string' ||
      !crypto.timingSafeEqual(digest(req.body.password), digest(ADMIN_PASSWORD)))
    return res.status(401).json({error:'Incorrect password.'});
  adminSessions.delete(sessionId(req));
  const id = crypto.randomBytes(32).toString('hex');
  adminSessions.set(id,Date.now()+sessionLife);
  setTimeout(()=>adminSessions.delete(id),sessionLife).unref();
  res.cookie('us_admin',id,{...cookieOptions(req),maxAge:sessionLife}).sendStatus(204);
});
app.delete('/api/admin/session', (req,res) => {
  adminSessions.delete(sessionId(req));
  res.clearCookie('us_admin',cookieOptions(req)).sendStatus(204);
});
function adminAuth(req,res,next) {
  const remaining=(adminSessions.get(sessionId(req)) || 0)-Date.now();
  if (remaining<=0) return res.status(401).json({error:'Sign in to continue.'});
  res.set('X-Session-Remaining',String(remaining));
  next();
}

const monitor = require('./monitor').mount({app, adminAuth, db, pg:neonSql, cleanup,
  url:LIVEKIT_URL, key:LIVEKIT_API_KEY, secret:LIVEKIT_API_SECRET});
require("./updates").mount({app,adminAuth,auth,rateLimit});
const usage = require("./usage");
const eraseUsage = usage.mount({app,db,pg:neonSql,ready:neonReady,auth,adminAuth,rateLimit,day:pacificQuotaDay});
app.get('/api/admin/state', rateLimit(60, 60_000), adminAuth, async (_req, res) => {
  try {
    const snapshotTime = Date.now();
    const day = pacificQuotaDay(snapshotTime);
    const used = await getYoutubeQuotaUsed(day);
    const open = neonSql
      ? (await neonReady, await neonSql.query('SELECT code FROM talk_rooms WHERE closed_at IS NULL ORDER BY created_at DESC'))
      : db.prepare('SELECT code FROM rooms WHERE closed_at IS NULL ORDER BY created_at DESC').all();
    const rooms = open.map(({ code }) => {
      const online = [...(live.get(code)?.members.values() || [])].filter(m => m.ws?.readyState === 1);
      return { code, members: online.length, names: online.map(m => m.user.name) };
    });
    res.json({
      config: runtimeConfig,
      updatedAt: runtimeConfigUpdatedAt,
      quota: { day, used, resetsAt: nextPacificMidnight(snapshotTime), budget: runtimeConfig.youtubeChatQuotaBudget },
      server: {
        uptimeSec: Math.floor(process.uptime()),
        dbMode: neonSql ? 'neon' : 'sqlite',
        wsClients: wss.clients.size,
        activeRooms: rooms.length,
      },
      rooms,
    });
  } catch (e) {
    console.error('admin state failed:', e.message);
    res.status(500).json({ error: 'could not load admin state' });
  }
});

app.put('/api/admin/config', rateLimit(30, 60_000), adminAuth, async (req, res) => {
  try {
    const saved = await saveRuntimeConfig(req.body || {});
    const payload = JSON.stringify({ t: 'config_update', config: saved, updatedAt: runtimeConfigUpdatedAt });
    for (const client of wss.clients) {
      if (client.readyState === 1) client.send(payload);
    }
    res.json({ ok: true, config: saved, updatedAt: runtimeConfigUpdatedAt });
  } catch (e) {
    console.error('admin config update failed:', e.message);
    res.status(500).json({ error: 'could not save config' });
  }
});

app.post('/api/admin/rooms/:code/close', rateLimit(30, 60_000), adminAuth, async (req, res) => {
  const code = clean(req.params.code, 8).toUpperCase();
  if (!code) return res.status(400).json({ error: 'room code required' });
  try {
    if (!await roomByCode(code)) return res.status(404).json({ error: 'Room already closed or unavailable' });
    const voiceClosed = await closeRoom(code);
    res.json({ ok: true, voiceClosed });
  } catch {
    res.status(500).json({ error: 'Room closure failed. Refresh and retry.' });
  }
});


app.use('/admin', (_req, res, next) => {
  res.set({
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer'
  });
  next();
});
for (const file of ['app.js','styles.css','mark.svg','licenses/jsqr.txt','licenses/qrcode-generator.txt']) {
  app.get('/admin/'+file, (_req,res)=>res.sendFile(path.join(__dirname,'admin',file)));
}
app.get('/admin', (_req, res) => res.sendFile(path.join(__dirname, 'admin', 'index.html')));

async function auth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  try {
    const user = token ? await sessionUser(token) : null;
    if (!user) return res.status(401).json({ error: 'unauthorized' });
    req.user = user;
    next();
  } catch (e) {
    console.error('authentication lookup failed:', e);
    res.status(503).json({ error: 'authentication service unavailable' });
  }
}

// Only the authenticated principal can delete their own account. Never accept a target ID.
app.get('/api/account', auth, (req, res) => {
  res.set('Cache-Control', 'no-store').json({ id: req.user.id, email: req.user.email || '' });
});

app.delete('/api/session', auth, async (req, res) => {
  const token = req.headers.authorization.slice(7);
  try {
    if (neonSql) await neonSql.query('DELETE FROM talk_sessions WHERE token=$1', [token]);
    else db.prepare('DELETE FROM sessions WHERE token=?').run(token);
    for (const [state, pending] of pendingYoutubeOAuth) {
      if (pending.session === token) pendingYoutubeOAuth.delete(state);
    }
    for (const ws of wss.clients) if (ws.authToken === token) ws.close(1000, 'signed out');
    res.json({ ok: true });
  } catch { res.status(503).json({ error: 'Sign out failed' }); }
});

async function eraseAccount(id) {
  const statements = [
    'DELETE FROM messages WHERE user_id=? OR room_code IN (SELECT code FROM rooms WHERE host_id=?)',
    'DELETE FROM rooms WHERE host_id=?',
    'DELETE FROM youtube_credentials WHERE user_id=?',
    'DELETE FROM sessions WHERE user_id=?',
    'DELETE FROM users WHERE id=?'
  ];
  if (!neonSql) {
    db.transaction(() => {
      for (const sql of statements) db.prepare(sql).run(...(sql.includes(' OR ') ? [id, id] : [id]));
    })();
    return;
  }
  const client = await neonSql.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT id FROM talk_users WHERE id=$1 FOR UPDATE', [id]);
    for (const sql of statements) {
      const pg = sql.replace(/\b(messages|rooms|sessions|users)\b/g, 'talk_$1').replaceAll('?', '$1');
      await client.query(pg, [id]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally { client.release(); }
}

app.delete('/api/account', rateLimit(10, 60000), auth, async (req, res) => {
  const id = req.user.id;
  if (req.body?.confirm !== 'DELETE' || req.body?.accountId !== id) {
    return res.status(400).json({ error: 'Confirm the current account first' });
  }
  try {
    const refresh = await getYoutubeRefreshToken(id);
    for (const [state, pending] of pendingYoutubeOAuth) {
      if (pending.userId === id) pendingYoutubeOAuth.delete(state);
    }
    const owned = neonSql
      ? await neonSql.query('SELECT code FROM talk_rooms WHERE host_id=$1 AND closed_at IS NULL', [id])
      : db.prepare('SELECT code FROM rooms WHERE host_id=? AND closed_at IS NULL').all(id);
    for (const {code} of owned) await closeRoom(code);
    for (const ws of wss.clients) if (ws.user?.id === id) {
      await leaveRoom(ws, true);
      ws.terminate();
    }
    for (const [code, room] of live) {
      if (room.members.delete(id)) broadcast(code, { t: 'member_leave', id });
    }
    await eraseUsage(id);
    await eraseAccount(id);
    let revoked = true;
    if (refresh) {
      revoked = await fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST', body: new URLSearchParams({ token: refresh }), signal: AbortSignal.timeout(5000)
      }).then(r => r.ok).catch(() => false);
    }
    res.json({ ok: true, revoked });
  } catch { res.status(503).json({ error: 'Deletion could not be confirmed. Retry or contact support.' }); }
});

function googleOnly(req,res,next) {
  if (!req.user.google_sub) return res.status(403).json({error:'Sign in with Google to use TalkRoom'});
  next();
}

// Keep the Talk Room identity aligned with the editable in-app Google profile name.
app.patch('/api/profile', auth, googleOnly, async (req, res) => {
  try {
    const name = clean(req.body.name, 32);
    if (!name) return res.status(400).json({ error: 'display name required' });
    const avatar = req.body.avatar === undefined ? (req.user.avatar || '') : String(req.body.avatar || '').trim();
    if (avatar !== (req.user.avatar || '')) {
      // Only the verified Google sign-in flow can change the photo.
      return res.status(400).json({error:'Refresh your Google profile first'});
    }
    if (name === req.user.name && avatar === (req.user.avatar || ''))
      return res.json({user:publicUser(req.user)});
    let updated;
    if (neonSql) {
      await neonReady;
      updated = (await neonSql.query(
        'UPDATE talk_users SET name=$1, avatar=$2 WHERE id=$3 RETURNING *', [name, avatar || null, req.user.id]
      ))[0];
    } else {
      q.updateProfile.run(name, avatar || null, req.user.id);
      updated = q.userById.get(req.user.id);
    }
    for (const client of wss.clients) {
      if (client.user?.id === updated.id) client.user = updated;
    }
    for (const [code, liveRoomState] of live) {
      const member = liveRoomState.members.get(updated.id);
      if (!member) continue;
      member.user = updated;
      for (const {ws} of liveRoomState.members.values())
        send(ws, {t:'member_update',id:updated.id,name,...avatarFields(updated,ws?.compact)});
    }
    res.json({ user: publicUser(updated) });
  } catch (error) {
    console.error('profile update failed:', error);
    res.status(503).json({ error: 'could not update profile name' });
  }
});

// Production LiveKit token endpoint. API secrets never leave this backend. Tokens are short-lived
// and publish microphone audio only; camera publishing is intentionally not granted.
app.post('/api/livekit/token', auth, googleOnly, async (req, res) => {
  try {
    if (!LIVEKIT_URL || !LIVEKIT_API_KEY || !LIVEKIT_API_SECRET) {
      return res.status(503).json({ error: 'LiveKit is not configured on the server' });
    }
    const room = clean(req.body.room, 64);
    if (!room || !/^[A-Za-z0-9_-]+$/.test(room)) return res.status(400).json({ error: 'valid room is required' });
    const roomCode = room.toUpperCase();
    const record = await roomByCode(roomCode);
    if (!record) return res.status(404).json({ error: 'room not found' });
    const member = live.get(roomCode)?.members.get(req.user.id);
    if (member?.ws?.readyState !== 1 || member.ws.authToken !== req.headers.authorization.slice(7)) return res.status(403).json({ error: 'join the room before requesting voice access' });
    const canPublish = member.role === 'host' || member.role === 'speaker';
    const identity = `u_${req.user.id}`;
    const at = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, {
      identity, name: clean(req.user.name, 32), ttl: '10m'
    });
    at.addGrant({
      room: roomCode, roomJoin: true, canSubscribe: true, canPublish,
      canPublishData: true, ...(canPublish ? { canPublishSources: [TrackSource.MICROPHONE] } : {})
    });
    monitor.watch();
    res.json({ url: LIVEKIT_URL, token: await at.toJwt(), identity });
  } catch (e) {
    console.error('LiveKit token failed:', e);
    res.status(500).json({ error: 'could not create LiveKit token' });
  }
});

async function startSession(user) {
  const token = newToken();
  await persistSession(token, user.id, now());
  return { token, user: publicUser(user) };
}

app.post('/api/auth/guest', (_req,res) => res.status(403).json({error:'Sign in with Google'}));

// Verify a Google OAuth access token by asking Google who it belongs to (no client secret needed).
app.post('/api/auth/google', async (req, res) => {
  try {
    const accessToken = clean(req.body.accessToken, 4096);
    if (!accessToken) return res.status(400).json({ error: 'accessToken required' });
    const r = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      signal: AbortSignal.timeout(8000),
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!r.ok) return res.status(401).json({ error: 'google token rejected' });
    const info = await r.json();
    const clients = [GOOGLE_CLIENT_ID, ...(process.env.GOOGLE_ANDROID_CLIENT_IDS || '').split(',')]
      .map(x => x.trim()).filter(Boolean);
    if (!clients.length) return res.status(503).json({ error: 'Google client IDs are not configured' });
    const check = await fetch('https://oauth2.googleapis.com/tokeninfo', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ access_token: accessToken }), signal: AbortSignal.timeout(8000)
    });
    const grant = await check.json();
    if (!check.ok || !clients.includes(grant.aud) || !info.sub || grant.sub !== info.sub ||
        !info.email || info.email_verified !== true || !(Number(grant.expires_in) > 0)) {
      return res.status(401).json({ error: 'Verify the Android OAuth client ID and sign in again' });
    }
    const name = clean(req.body.name || info.name || info.email, 32) || 'Streamer';
    let user = info.sub ? await userByGoogle(info.sub) : null;
    const previous = req.headers.authorization?.startsWith('Bearer ')
      ? await sessionUser(req.headers.authorization.slice(7)) : null;
    if (previous?.google_sub && previous.google_sub !== info.sub) {
      return res.status(409).json({ error: 'Sign out before switching Google profiles' });
    }
    if (previous && previous.id !== user?.id && await getYoutubeRefreshToken(previous.id)) {
      return res.status(409).json({ error: 'Disconnect YouTube before switching profiles' });
    }
    if (!user && previous && !previous.google_sub) {
      // Preserve the signed-in guest's rooms and messages on their first Google connection.
      if (neonSql) {
        await neonSql.query('UPDATE talk_users SET google_sub=$1 WHERE id=$2 AND google_sub IS NULL', [info.sub, previous.id]);
      } else {
        db.prepare('UPDATE users SET google_sub=? WHERE id=? AND google_sub IS NULL').run(info.sub, previous.id);
      }
      user = await userByGoogle(info.sub);
      if (!user) return res.status(409).json({ error: 'Please retry sign-in' });
    }
    if (!user) {
      const id = 'u_' + crypto.randomBytes(8).toString('hex');
      user = await saveUser({ id, name, email: info.email || null, google_sub: info.sub || null, avatar: info.picture || null, created_at: now() });
    } else {
      user = await saveUser({ ...user, name, email: info.email || user.email || null, avatar: info.picture || user.avatar || null });
    }
    const signedIn = await startSession(user);
    if (previous) {
      const oldToken = req.headers.authorization.slice(7);
      if (neonSql) await neonSql.query('DELETE FROM talk_sessions WHERE token=$1', [oldToken]);
      else db.prepare('DELETE FROM sessions WHERE token=?').run(oldToken);
    }
    res.json(signedIn);
  } catch (e) {
    res.status(500).json({ error: 'google verification failed' });
  }
});

function encryptRefreshToken(token) {
  if (!/^[a-f0-9]{64}$/i.test(YOUTUBE_TOKEN_ENCRYPTION_KEY)) throw new Error('YOUTUBE_TOKEN_ENCRYPTION_KEY must be 32-byte hex');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(YOUTUBE_TOKEN_ENCRYPTION_KEY, 'hex'), iv);
  const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return [iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
}
function decryptRefreshToken(value) {
  const [iv, tag, data] = String(value).split('.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(YOUTUBE_TOKEN_ENCRYPTION_KEY, 'hex'), Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
}
async function saveYoutubeRefreshToken(userId, token) {
  const encrypted = encryptRefreshToken(token);
  if (neonSql) {
    await neonReady;
    await neonSql.query(`INSERT INTO youtube_credentials (user_id,refresh_token,updated_at) VALUES ($1,$2,$3)
      ON CONFLICT (user_id) DO UPDATE SET refresh_token=EXCLUDED.refresh_token,updated_at=EXCLUDED.updated_at`, [userId, encrypted, now()]);
  } else db.prepare(`INSERT INTO youtube_credentials (user_id,refresh_token,updated_at) VALUES (?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET refresh_token=excluded.refresh_token,updated_at=excluded.updated_at`).run(userId, encrypted, now());
}
async function getYoutubeRefreshToken(userId) {
  let row;
  if (neonSql) {
    await neonReady;
    row = (await neonSql.query('SELECT refresh_token FROM youtube_credentials WHERE user_id=$1', [userId]))[0];
  } else row = db.prepare('SELECT refresh_token FROM youtube_credentials WHERE user_id=?').get(userId);
  return row ? decryptRefreshToken(row.refresh_token) : null;
}

// OAuth web-server flow: refresh tokens stay server-side and are encrypted at rest.
app.post('/api/youtube/oauth/start', rateLimit(10, 10 * 60_000), auth, async (req, res) => {
  if (!req.user.google_sub) return res.status(403).json({ error: 'Sign in with Google in Settings before connecting YouTube.' });
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_REDIRECT_URI || !YOUTUBE_TOKEN_ENCRYPTION_KEY) {
    return res.status(503).json({ error: 'YouTube server OAuth is not configured' });
  }
  const state = crypto.randomBytes(32).toString('hex');
  pendingYoutubeOAuth.set(state, { userId: req.user.id, session: req.headers.authorization.slice(7), expiresAt: now() + 10 * 60 * 1000 });
  const params = new URLSearchParams({ client_id: GOOGLE_CLIENT_ID, redirect_uri: GOOGLE_REDIRECT_URI,
    response_type: 'code', scope: 'https://www.googleapis.com/auth/youtube', access_type: 'offline',
    prompt: 'consent', include_granted_scopes: 'true', state });
  res.json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${params}` });
});

app.get('/api/youtube/oauth/callback', async (req, res) => {
  const state = clean(req.query.state, 64);
  const pending = pendingYoutubeOAuth.get(state);
  pendingYoutubeOAuth.delete(state);
  if (!pending || pending.expiresAt < now()) return res.status(400).send('OAuth state expired. Return to UniqueStream and try again.');
  if (req.query.error) return res.redirect(`${GOOGLE_APP_REDIRECT_URI}?ok=0`);
  try {
    const response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({
        code: clean(req.query.code, 4096), client_id: GOOGLE_CLIENT_ID, client_secret: GOOGLE_CLIENT_SECRET,
        redirect_uri: GOOGLE_REDIRECT_URI, grant_type: 'authorization_code' }) });
    const tokens = await response.json();
    if (!response.ok) throw new Error(tokens.error || 'Google code exchange failed');
    if ((await sessionUser(pending.session))?.id !== pending.userId) {
      return res.status(410).send('Session expired. Please sign in again.');
    }
    if (tokens.refresh_token) await saveYoutubeRefreshToken(pending.userId, tokens.refresh_token);
    else if (!await getYoutubeRefreshToken(pending.userId)) throw new Error('Google did not return a refresh token; revoke app grant and reconnect');
    return res.redirect(`${GOOGLE_APP_REDIRECT_URI}?ok=1`);
  } catch (e) {
    console.error('YouTube OAuth callback failed:', e.message);
    return res.redirect(`${GOOGLE_APP_REDIRECT_URI}?ok=0`);
  }
});

app.get('/api/youtube/oauth/status', auth, async (req, res) => {
  try { res.json({ connected: !!(await getYoutubeRefreshToken(req.user.id)) }); }
  catch (e) { console.error('YouTube OAuth status failed:', e.message); res.status(503).json({ error: 'YouTube credentials unavailable' }); }
});

app.delete('/api/youtube/oauth', auth, async (req, res) => {
  try {
    const refreshToken = await getYoutubeRefreshToken(req.user.id);
    if (neonSql) {
      await neonReady;
      await neonSql.query('DELETE FROM youtube_credentials WHERE user_id=$1', [req.user.id]);
    } else db.prepare('DELETE FROM youtube_credentials WHERE user_id=?').run(req.user.id);
    if (refreshToken) {
      await fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: refreshToken }),
      }).catch((e) => console.warn('Google grant revoke request failed:', e.message));
    }
    res.json({ ok: true });
  } catch (e) { console.error('YouTube disconnect failed:', e.message); res.status(503).json({ error: 'Could not disconnect YouTube' }); }
});

app.post('/api/youtube/oauth/access-token', auth, async (req, res) => {
  try {
    const refreshToken = await getYoutubeRefreshToken(req.user.id);
    if (!refreshToken) return res.status(404).json({ error: 'YouTube channel is not connected' });
    const response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({
        client_id: GOOGLE_CLIENT_ID, client_secret: GOOGLE_CLIENT_SECRET, refresh_token: refreshToken,
        grant_type: 'refresh_token' }) });
    const body = await response.json();
    if (!response.ok) return res.status(401).json({ error: 'YouTube authorization expired; reconnect your channel' });
    res.json({ accessToken: body.access_token, expiresIn: body.expires_in });
  } catch (e) { console.error('YouTube token refresh failed:', e.message); res.status(503).json({ error: 'Could not refresh YouTube authorization' }); }
});

app.use('/api/rooms', auth, googleOnly);
// Old clients expect an array. Never expose an invitation directory.
app.get('/api/rooms', (_req, res) => res.json([]));

app.get('/api/rooms/mine', async (req, res) => {
  try { res.json((await listOwnedRooms(req.user.id)).map(roomDto)); }
  catch (e) { console.error('list owned rooms failed:', e); res.status(503).json({ error: 'room database unavailable' }); }
});

app.post('/api/rooms', async (req, res) => {
  if (!runtimeConfig.talkRoomsEnabled) return res.status(503).json({ error: 'Talk Rooms are currently paused by admin' });
  const name = clean(req.body.name, 40) || `${req.user.name}'s room`;
  const topic = clean(req.body.topic, 80);
  const isPublic = 0;
  const openMic = req.body.openMic === false ? 0 : 1;
  const max = Math.min(Math.max(parseInt(req.body.maxMembers || 8, 10) || 8, 2), runtimeConfig.maxRoomMembers);
  try {
    const code = await newRoomCode();
    const createdAt = now();
    const record = await insertRoomRecord({
      code, name, topic, host_id: req.user.id, is_public: isPublic,
      open_mic: openMic, locked: false, max_members: max, created_at: createdAt,
    });
    emptyRoomsSince.set(code, createdAt);
    res.json(roomDto(record));
  } catch (e) { console.error('create room failed:', e); res.status(503).json({ error: 'could not save room' }); }
});

app.get('/api/rooms/:code', async (req, res) => {
  const r = await roomByCode(clean(req.params.code, 8).toUpperCase());
  if (!r) return res.status(404).json({ error: 'room not found' });
  res.json(roomDto(r));
});

function roomMember(req,res,next) {
  const code = clean(req.params.code,8).toUpperCase();
  const room = live.get(code);
  const ws = room?.members.get(req.user.id)?.ws;
  if (!ws || ws.readyState !== 1 || ws.roomCode !== code ||
      ws.authToken !== req.headers.authorization.slice(7) || closingRooms.has(code))
    return res.status(403).json({error:'Active room membership required'});
  req.activeRoom = room;
  res.set('Cache-Control','private, no-store');
  next();
}
app.get('/api/rooms/:code/avatar/:id', roomMember, (req,res)=>{
  const user = req.activeRoom.members.get(req.params.id)?.user;
  if (!user) return res.status(404).json({error:'Member unavailable'});
  res.json({avatar:user.avatar || '',version:avatarVersion(user.avatar)});
});
app.get('/api/rooms/:code/messages', roomMember, async (req, res) => {
  const code = clean(req.params.code, 8).toUpperCase();
  const limit = Math.max(1,Math.min(parseInt(req.query.limit || '50', 10) || 50, 200));
  try { res.json(await listMessages(code, limit)); }
  catch (e) { console.error('room history failed:', e); res.status(503).json({ error: 'room history unavailable' }); }
});

app.delete('/api/rooms/:code', async (req, res) => {
  const code = clean(req.params.code, 8).toUpperCase();
  const r = await roomByCode(code);
  if (!r) return res.status(404).json({ error: 'room not found' });
  if (r.host_id !== req.user.id) return res.status(403).json({ error: 'only the host can close the room' });
  await closeRoom(code);
  res.json({ ok: true });
});

// ---------------------------------------------------------------- realtime
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });

function send(ws, obj) {
  if (ws?.readyState === 1) ws.send(JSON.stringify(obj));
}
function broadcast(code, obj, exceptUserId) {
  const lr = live.get(code);
  if (!lr) return;
  const data = JSON.stringify(obj);
  for (const m of lr.members.values()) {
    if (m.user.id !== exceptUserId && m.ws?.readyState === 1) m.ws.send(data);
  }
}
const closingRooms = new Map();
function closeRoom(code) {
  if (!closingRooms.has(code)) closingRooms.set(code,
    finishClose(code).finally(()=>closingRooms.delete(code)));
  return closingRooms.get(code);
}
async function finishClose(code) {
  await purgeClosed(code);
  emptyRoomsSince.delete(code);
  broadcast(code, { t: 'room_closed' });
  const lr = live.get(code);
  if (lr) {
    for (const m of lr.members.values()) { try { m.ws.close(1000, 'room closed'); } catch (_) {} }
    live.delete(code);
  }
  if (LIVEKIT_URL && LIVEKIT_API_KEY && LIVEKIT_API_SECRET) {
    try {
      const voice = new RoomServiceClient(LIVEKIT_URL.replace(/^ws/, 'http'), LIVEKIT_API_KEY, LIVEKIT_API_SECRET);
      await voice.deleteRoom(code);
    } catch (e) {
      if (e.status !== 404 && e.code !== 'not_found') return false;
    }
  }
  return true;
}
async function leaveRoom(ws, explicit = false) {
  const code = ws.roomCode;
  if (!code) return;
  const lr = live.get(code);
  ws.roomCode = null;
  if (!lr) return;
  const m = lr.members.get(ws.user.id);
  if (m && (m.ws === ws || !m.ws)) {
    if (!explicit) {
      // 60-second network drop grace window: do not drop member or spam leave immediately
      m.disconnectedAt = now();
      m.ws = null;
      return;
    }
    lr.members.delete(ws.user.id);
    broadcast(code, { t: 'member_leave', id: ws.user.id });
    // Keep the creator as the durable host even while temporarily disconnected. A
    // reconnecting host reclaims the role from rooms.host_id; never promote a guest
    // merely because Render/network briefly dropped the host's WebSocket.
    if (lr.members.size === 0) {
      live.delete(code);
      emptyRoomsSince.set(code, now());
    }
  }
}

async function handleJoin(ws, msg) {
  if (!runtimeConfig.talkRoomsEnabled) return send(ws, { t: 'error', code: 'disabled', message: 'Talk Rooms are currently paused' });
  const code = clean(msg.room, 8).toUpperCase();
  const r = await roomByCode(code);
  if (!r) return send(ws, { t: 'error', code: 'no_room', message: 'Room not found' });
  if (closingRooms.has(code) || ws.readyState !== 1 || ws.roomCode) return;
  ws.compact = msg.avatarVersions === true;
  const lr = liveRoom(code);
  const existing = lr.members.get(ws.user.id);
  const wasGraceDisconnected = !!(existing && existing.disconnectedAt);
  if (!existing) {
    if (r.locked && r.host_id !== ws.user.id) return send(ws, { t: 'error', code: 'locked', message: 'Room is locked' });
    if (lr.members.size >= r.max_members) return send(ws, { t: 'error', code: 'full', message: 'Room is full' });
  } else {
    if (existing.ws && existing.ws !== ws) {
      try { existing.ws.close(4000, 'joined elsewhere'); } catch (_) {}
    }
    existing.disconnectedAt = null;
  }
  const isHost = r.host_id === ws.user.id;
  const member = existing || {
    user: ws.user, uid: lr.nextUid++, muted: false, hostMuted: false, hand: false,
    role: isHost ? 'host' : (r.open_mic ? 'speaker' : 'listener'),
  };
  member.user = ws.user;
  member.ws = ws;
  member.disconnectedAt = null;
  lr.members.set(ws.user.id, member);
  emptyRoomsSince.delete(code);
  ws.roomCode = code;
  const history = await listMessages(code, 30);
  if (live.get(code) !== lr || closingRooms.has(code) || member.ws !== ws) return;
  send(ws, {
    t: 'joined', room: roomDto(r), you: memberDto(member,ws.compact),
    members: [...lr.members.values()].map(m=>memberDto(m,ws.compact)), history,
  });
  if (!wasGraceDisconnected) {
    for (const peer of lr.members.values()) if (peer !== member)
      send(peer.ws, {t:'member_join',member:memberDto(member,peer.ws?.compact)});
  }
}

async function handleHost(ws, msg) {
  const code = ws.roomCode;
  const lr = code && live.get(code);
  const r = code && await roomByCode(code);
  if (!lr || !r) return;
  const isHost = r.host_id === ws.user.id || lr.members.get(ws.user.id)?.role === 'host';
  if (!isHost) return send(ws, { t: 'error', code: 'forbidden', message: 'Host only' });
  const target = msg.target ? lr.members.get(String(msg.target)) : null;
  switch (msg.action) {
    case 'mute': case 'unmute':
      if (!target) return;
      target.muted = msg.action === 'mute';
      target.hostMuted = msg.action === 'mute';
      broadcast(code, { t: 'member_update', id: target.user.id, muted: target.muted, hostMuted: target.hostMuted });
      break;
    case 'mute_all':
      for (const m of lr.members.values()) if (m.role !== 'host') { m.muted = true; m.hostMuted = true; }
      broadcast(code, { t: 'mute_all' });
      break;
    case 'promote': case 'demote':
      if (!target) return;
      target.role = msg.action === 'promote' ? 'speaker' : 'listener';
      target.hand = false;
      broadcast(code, { t: 'member_update', id: target.user.id, role: target.role, hand: false });
      break;
    case 'kick':
      if (!target || target.user.id === ws.user.id) return;
      if (target.ws) send(target.ws, { t: 'kicked' });
      lr.members.delete(target.user.id);
      broadcast(code, { t: 'member_leave', id: target.user.id });
      if (lr.members.size === 0) {
        live.delete(code);
        emptyRoomsSince.set(code, now());
      }
      if (target.ws) {
        try { target.ws.close(4001, 'kicked'); } catch (_) {}
      }
      break;
    case 'lock': case 'unlock':
      await updateRoom(code, 'locked', msg.action === 'lock');
      broadcast(code, { t: 'room_update', locked: msg.action === 'lock' });
      break;
    case 'close':
      await closeRoom(code);
      break;
    default: break;
  }
}

wss.on('connection', async (ws, req) => {
  const queuedMessages = [];
  const queueMessage = (data, isBinary) => queuedMessages.push([data, isBinary]);
  ws.on('message', queueMessage);
  const authorization = req.headers.authorization || '';
  // Keep query-token auth temporarily for older installed app versions during rollout.
  const legacyQueryToken = new URL(req.url, 'http://localhost').searchParams.get('token') || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : legacyQueryToken;
  let user = null;
  try { user = token ? await sessionUser(token) : null; }
  catch (e) { console.error('websocket auth lookup failed:', e); ws.close(1013, 'auth service unavailable'); return; }
  if (!user?.google_sub) { ws.close(4401, 'unauthorized'); return; }
  ws.user = user;
  ws.authToken = token;
  ws.lastTouch = now();
  ws.isAlive = true;
  ws.roomCode = null;
  ws.chatWindowStartedAt = 0;
  ws.chatWindowCount = 0;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (data, isBinary) => {
    try {
      if (ws.roomCode && (closingRooms.has(ws.roomCode) || live.get(ws.roomCode)?.members.get(ws.user.id)?.ws !== ws)) return;
      if (isBinary) {
        // voice frame
        const code = ws.roomCode;
        const lr = code && live.get(code);
        if (!lr || data.length > runtimeConfig.maxVoiceFrameBytes || data.length < 4) return;
        const me = lr.members.get(ws.user.id);
        if (!me || me.muted || me.role === 'listener') return;
        const out = Buffer.allocUnsafe(4 + data.length);
        out.writeUInt32BE(me.uid, 0);
        data.copy(out, 4);
        for (const m of lr.members.values()) {
          if (m !== me && m.ws?.readyState === 1 && m.ws.bufferedAmount < 256 * 1024) m.ws.send(out, { binary: true });
        }
        return;
      }
      const msg = JSON.parse(data.toString());
      if (msg.t === 'chat') {
        const time = now();
        if (time - ws.chatWindowStartedAt >= runtimeConfig.chatRateLimitWindowMs) {
          ws.chatWindowStartedAt = time;
          ws.chatWindowCount = 0;
        }
        if (++ws.chatWindowCount > runtimeConfig.chatRateLimitCount) {
          return send(ws, { t: 'error', code: 'rate_limited', message: 'Please slow down chat messages' });
        }
      }
      switch (msg.t) {
        case 'heartbeat':
          // App-level messages (not just protocol ping frames) keep active room sockets
          // visible to hosting platforms that suspend idle free web services.
          if (ws.roomCode && live.has(ws.roomCode)) send(ws, { t: 'heartbeat_ack', ts: now() });
          break;
        case 'join': void handleJoin(ws, msg).catch((e) => { console.error('join failed:', e); send(ws, { t: 'error', code: 'join_failed', message: 'Could not join room' }); }); break;
        case 'leave': void leaveRoom(ws, true).catch((e) => console.error('leave failed:', e)); break;
        case 'chat': {
          const code = ws.roomCode; const text = clean(msg.text, 300);
          if (!code || !text) break;
          const ts = now();
          void insertMessage(code, ws.user, text, ts).then((id) => {
            broadcast(code, { t: 'chat', id, userId: ws.user.id, name: ws.user.name, text, ts });
          }).catch((e) => { console.error('chat persistence failed:', e); send(ws, { t: 'error', code: 'chat_failed', message: 'Message could not be saved' }); });
          break;
        }
        case 'mute_self': {
          const lr = live.get(ws.roomCode); const me = lr && lr.members.get(ws.user.id);
          if (!me || me.hostMuted || (msg.muted === false && me.role === 'listener')) break;
          me.muted = !!msg.muted;
          broadcast(ws.roomCode, { t: 'member_update', id: me.user.id, muted: me.muted });
          break;
        }
        case 'raise_hand': {
          const lr = live.get(ws.roomCode); const me = lr && lr.members.get(ws.user.id);
          if (!me) break;
          me.hand = !!msg.raised;
          broadcast(ws.roomCode, { t: 'member_update', id: me.user.id, hand: me.hand });
          break;
        }
        case 'react':
          if (ws.roomCode) broadcast(ws.roomCode, { t: 'react', id: ws.user.id, name: ws.user.name, emoji: clean(msg.emoji, 8) });
          break;
        case 'host': void handleHost(ws, msg).catch((e) => { console.error('host action failed:', e); send(ws, { t: 'error', code: 'host_failed', message: 'Host action failed' }); }); break;
        default: break;
      }
    } catch (e) {
      send(ws, { t: 'error', code: 'bad_message', message: 'Bad message' });
    }
  });
  ws.off('message', queueMessage);
  ws.on('close', () => { void leaveRoom(ws, false).catch((e) => console.error('room cleanup failed:', e)); });
  ws.on('error', () => { void leaveRoom(ws, false).catch((e) => console.error('room cleanup failed:', e)); });
  send(ws, { t: 'hello', user: {id:user.id,name:user.name} });
  queuedMessages.forEach(([data, isBinary]) => ws.emit('message', data, isBinary));
});

setInterval(() => {
  for (const [state, pending] of pendingYoutubeOAuth) if (pending.expiresAt < now()) pendingYoutubeOAuth.delete(state);
  for (const [key, bucket] of httpRateBuckets) if (bucket.until < now()) httpRateBuckets.delete(key);
  // Grace period cleanup: remove participants whose connection has been lost for > 60 seconds
  const currentTime = now();
  for (const [code, lr] of live.entries()) {
    for (const [userId, m] of lr.members.entries()) {
      if (m.disconnectedAt && (currentTime - m.disconnectedAt > runtimeConfig.disconnectGraceMs)) {
        lr.members.delete(userId);
        broadcast(code, { t: 'member_leave', id: userId });
        if (lr.members.size === 0) {
          live.delete(code);
          emptyRoomsSince.set(code, currentTime);
        }
      }
    }
  }
  if (runtimeConfig.emptyRoomAutoCloseMinutes > 0) {
    const maxEmptyMs = runtimeConfig.emptyRoomAutoCloseMinutes * 60_000;
    for (const [code, emptyAt] of emptyRoomsSince.entries()) {
      const lr = live.get(code);
      if (lr && lr.members.size > 0) {
        emptyRoomsSince.delete(code);
        continue;
      }
      if (currentTime - emptyAt >= maxEmptyMs) {
        void closeRoom(code).catch((e) => console.error('auto-close empty room failed:', code, e));
      }
    }
  }
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    if (ws.authToken && currentTime - ws.lastTouch >= 3600000) {
      ws.lastTouch = currentTime;
      sessionUser(ws.authToken).then(user=>{if (!user?.google_sub) ws.close(4401,'expired');})
        .catch(()=>{ ws.lastTouch = currentTime-3500000; });
    }
    ws.isAlive = false;
    try { ws.ping(); } catch (_) {}
  }
}, 25000);

async function seedEmptyRooms() {
  try {
    const rows = neonSql
      ? (await neonReady, await neonSql.query('SELECT code FROM talk_rooms WHERE closed_at IS NULL'))
      : db.prepare('SELECT code FROM rooms WHERE closed_at IS NULL').all();
    const ts = now();
    for (const row of rows) {
      const lr = live.get(row.code);
      if (!lr || lr.members.size === 0) emptyRoomsSince.set(row.code, ts);
    }
  } catch (e) {
    console.warn('Could not seed empty room auto-close tracker:', e.message);
  }
}

neonReady.then(async () => {
  await purgeClosed();
  await maintainSessions(true);
  await monitor.init();
  setInterval(()=>maintainSessions().catch(()=>console.error('Session cleanup failed')), 6*3600000).unref();
}).then(loadRuntimeConfig).then(seedEmptyRooms).then(() => {
  server.listen(PORT, () => console.log(`UniqueStream Talk server listening on :${PORT}`));
});
