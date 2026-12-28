#!/usr/bin/env node
/**
 * Rebuilds `now-playing.svg` from what you are listening to right now.
 *
 * It reads the current song from Spotify, takes the song name, artist, album,
 * cover and time, finds the lyric line for that moment on LRCLIB, and draws a
 * card in the same style as `card.svg`. Run it from the repository root:
 *
 *   SPOTIFY_CLIENT_ID=... SPOTIFY_CLIENT_SECRET=... SPOTIFY_REFRESH_TOKEN=... \
 *     node scripts/now-playing.mjs
 *
 * The three Spotify values come from a Spotify app you own. Run
 * `node scripts/spotify-auth.mjs` once to get the refresh token.
 *
 * Any other player can feed the card too. Set NOW_PLAYING_INPUT to a JSON file
 * or URL, or pass `--input=path.json`:
 *
 *   { "source": "apple music", "track": "...", "artist": "...", "album": "...",
 *     "coverUrl": "https://...", "durationMs": 155000, "progressMs": 8000 }
 *
 * `coverFile` (a local image path) works in place of `coverUrl`.
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const OUT = path.join(ROOT, "now-playing.svg");

const FONT =
  "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";
const USER_AGENT = "izzv-now-playing-card";
const SPOTIFY_GREEN = "#1db954";

const escapeXml = (value) =>
  String(value ?? "").replace(
    /[<>&"']/g,
    (character) =>
      ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[
        character
      ],
  );

function fit(value, maxWidth, fontSize) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  const max = Math.max(4, Math.floor(maxWidth / (fontSize * 0.56)));
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

export function formatTime(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function parseLrc(text) {
  const stamp = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
  const lines = [];
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const times = [];
    let match;
    stamp.lastIndex = 0;
    while ((match = stamp.exec(raw))) {
      const fraction = match[3]
        ? Number(match[3].padEnd(3, "0").slice(0, 3)) / 1000
        : 0;
      times.push(Number(match[1]) * 60 + Number(match[2]) + fraction);
    }
    if (!times.length) continue;
    const line = raw.replace(stamp, "").trim();
    if (!line) continue;
    for (const time of times) lines.push({ time, text: line });
  }
  return lines.sort((left, right) => left.time - right.time);
}

export function pickLyric(lyrics, progressMs, durationMs) {
  const entries = parseLrc(lyrics?.synced);
  if (entries.length) {
    const now = Math.max(0, (Number(progressMs) || 0) / 1000);
    let index = -1;
    for (let cursor = 0; cursor < entries.length; cursor += 1) {
      if (entries[cursor].time <= now + 0.15) index = cursor;
      else break;
    }
    if (index < 0) {
      return { current: entries[0].text, next: entries[1]?.text ?? "" };
    }
    return {
      current: entries[index].text,
      next: entries[index + 1]?.text ?? "",
    };
  }

  const plain = String(lyrics?.plain ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^\[.*\]$/.test(line));
  if (plain.length && durationMs > 0) {
    const ratio = Math.min(0.999, Math.max(0, progressMs / durationMs));
    const index = Math.floor(ratio * plain.length);
    return { current: plain[index], next: plain[index + 1] ?? "" };
  }
  return { current: "", next: "" };
}

async function fetchLyrics({ track, artist, album, durationMs }) {
  if (!track) return null;
  const base = "https://lrclib.net/api";
  const headers = { "user-agent": USER_AGENT };
  const duration = Math.round((Number(durationMs) || 0) / 1000);

  try {
    const query = new URLSearchParams({ track_name: track });
    if (artist) query.set("artist_name", artist);
    if (album) query.set("album_name", album);
    if (duration > 0) query.set("duration", String(duration));

    const exact = await fetch(`${base}/get?${query}`, { headers });
    if (exact.ok) {
      const body = await exact.json();
      if (body.syncedLyrics || body.plainLyrics) {
        return { synced: body.syncedLyrics || null, plain: body.plainLyrics || null };
      }
    }

    const search = new URLSearchParams({ track_name: track });
    if (artist) search.set("artist_name", artist);
    const found = await fetch(`${base}/search?${search}`, { headers });
    if (!found.ok) return null;
    const list = await found.json();
    if (!Array.isArray(list) || !list.length) return null;

    const scored = list
      .filter((entry) => entry?.syncedLyrics || entry?.plainLyrics)
      .map((entry) => ({
        entry,
        gap: duration > 0 ? Math.abs((Number(entry.duration) || 0) - duration) : 0,
      }))
      .sort((left, right) => left.gap - right.gap);
    const best = scored[0]?.entry;
    if (!best) return null;
    return { synced: best.syncedLyrics || null, plain: best.plainLyrics || null };
  } catch {
    return null;
  }
}

function pickImage(images) {
  const list = Array.isArray(images)
    ? images.filter((image) => image?.url)
    : [];
  if (!list.length) return null;
  const sorted = [...list].sort(
    (left, right) => (Number(left.width) || 0) - (Number(right.width) || 0),
  );
  return (sorted.find((image) => (Number(image.width) || 0) >= 300) ?? sorted.at(-1)).url;
}

async function loadCover({ coverUrl, coverFile }) {
  try {
    if (coverFile) {
      const data = await readFile(coverFile);
      const ext = path.extname(coverFile).toLowerCase();
      const type = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
      return `data:${type};base64,${data.toString("base64")}`;
    }
    if (!coverUrl) return null;
    const response = await fetch(coverUrl, { headers: { "user-agent": USER_AGENT } });
    if (!response.ok) return null;
    const data = Buffer.from(await response.arrayBuffer());
    if (!data.length || data.length > 2_000_000) return null;
    const type = (response.headers.get("content-type") || "image/jpeg").split(";")[0].trim();
    return `data:${type};base64,${data.toString("base64")}`;
  } catch {
    return null;
  }
}

async function spotifyToken() {
  const id = (process.env.SPOTIFY_CLIENT_ID || "").trim();
  const secret = (process.env.SPOTIFY_CLIENT_SECRET || "").trim();
  const refresh = (process.env.SPOTIFY_REFRESH_TOKEN || "").trim();
  const missing = [
    !id && "SPOTIFY_CLIENT_ID",
    !secret && "SPOTIFY_CLIENT_SECRET",
    !refresh && "SPOTIFY_REFRESH_TOKEN",
  ].filter(Boolean);
  if (missing.length) {
    throw new Error(
      `${missing.join(", ")} not set. Add them as repository secrets. ` +
        "Create a Spotify app at https://developer.spotify.com/dashboard, " +
        "then run `node scripts/spotify-auth.mjs` once to get the refresh token.",
    );
  }

  const response = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refresh,
    }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.access_token) {
    throw new Error(
      `Spotify token request failed (HTTP ${response.status}): ${
        body.error_description || body.error || "no access token"
      }`,
    );
  }
  return body.access_token;
}

async function fetchSpotify() {
  const token = await spotifyToken();
  const response = await fetch(
    "https://api.spotify.com/v1/me/player/currently-playing",
    {
      headers: {
        authorization: `Bearer ${token}`,
        "user-agent": USER_AGENT,
      },
    },
  );
  if (response.status === 204) return null;
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 200);
    throw new Error(`Spotify answered HTTP ${response.status}: ${detail}`);
  }
  const body = await response.json().catch(() => null);
  const item = body?.item;
  if (!body || !item || body.currently_playing_type === "ad") return null;

  const isTrack = body.currently_playing_type !== "episode";
  return {
    source: "spotify",
    playing: true,
    paused: !body.is_playing,
    track: item.name || "unknown track",
    artist: isTrack
      ? (item.artists ?? []).map((entry) => entry?.name).filter(Boolean).join(", ") ||
        "unknown artist"
      : item.show?.name ?? "podcast",
    album: isTrack ? item.album?.name ?? "" : "podcast",
    coverUrl: pickImage(isTrack ? item.album?.images : item.images),
    durationMs: Number(item.duration_ms) || 0,
    progressMs: Number(body.progress_ms) || 0,
  };
}

function normalizeInput(raw) {
  if (!raw || typeof raw !== "object") return null;
  const track = raw.track ?? raw.title ?? raw.name ?? "";
  if (!track || raw.playing === false || raw.isPlaying === false) return null;
  return {
    source: String(raw.source ?? "music"),
    playing: true,
    paused: false,
    track: String(track),
    artist: String(raw.artist ?? raw.artistName ?? "unknown artist"),
    album: String(raw.album ?? raw.albumName ?? ""),
    coverUrl: raw.coverUrl ?? raw.cover ?? raw.image ?? null,
    coverFile: raw.coverFile ?? null,
    durationMs: Number(raw.durationMs ?? raw.duration ?? 0) || 0,
    progressMs: Number(raw.progressMs ?? raw.progress ?? 0) || 0,
  };
}

async function enrich(nowPlaying) {
  const cover = await loadCover(nowPlaying);
  const lyrics = await fetchLyrics(nowPlaying);
  const { current, next } = pickLyric(
    lyrics,
    nowPlaying.progressMs,
    nowPlaying.durationMs,
  );
  return { ...nowPlaying, cover, lyric: current, nextLyric: next };
}

const COVER_X = 44;
const COVER_Y = 68;
const COVER_SIZE = 150;
const TEXT_X = 222;
const RIGHT_X = 856;
const TEXT_WIDTH = RIGHT_X - TEXT_X;

function badge() {
  return [
    `<circle cx="180" cy="204" r="19" fill="${SPOTIFY_GREEN}" stroke="#0d0e14" stroke-width="3"/>`,
    `<path d="M169.5 197.6c6.6-2.5 15.6-2.1 22.6 1.7" fill="none" stroke="#0b0d12" stroke-width="2.7" stroke-linecap="round"/>`,
    `<path d="M170.8 204.6c5.4-1.9 12.7-1.6 18.4 1.4" fill="none" stroke="#0b0d12" stroke-width="2.2" stroke-linecap="round"/>`,
    `<path d="M172.2 211c4.3-1.5 10.4-1.3 15.1 1.4" fill="none" stroke="#0b0d12" stroke-width="1.8" stroke-linecap="round"/>`,
  ].join("\n    ");
}

function coverBlock(cover) {
  const frame = `<rect x="${COVER_X}" y="${COVER_Y}" width="${COVER_SIZE}" height="${COVER_SIZE}" rx="16" fill="#12141c" stroke="#262a38"/>`;
  if (!cover) {
    return `<g>
    ${frame}
    <text x="${COVER_X + COVER_SIZE / 2}" y="${COVER_Y + COVER_SIZE / 2 + 16}" text-anchor="middle" font-size="46" fill="#2b3042">♪</text>
    ${badge()}
  </g>`;
  }
  return `<g>
    <clipPath id="cover"><rect x="${COVER_X}" y="${COVER_Y}" width="${COVER_SIZE}" height="${COVER_SIZE}" rx="16"/></clipPath>
    <image href="${cover}" x="${COVER_X}" y="${COVER_Y}" width="${COVER_SIZE}" height="${COVER_SIZE}" preserveAspectRatio="xMidYMid slice" clip-path="url(#cover)"/>
    ${badge()}
  </g>`;
}

export function buildCard(state) {
  const playing = Boolean(state?.playing);
  const source = String(state?.source || "spotify");
  const label = playing && state?.paused ? `${source} · paused` : source;
  const WIDTH = 900;
  const HEIGHT = 260;

  let body;
  let aria;
  if (!playing) {
    aria = `nothing playing right now on ${source}`;
    body = `${coverBlock(null)}
  <g font-family="${FONT}">
    <text x="${TEXT_X}" y="134" font-size="24" font-weight="700" fill="#f5f5f7">nothing playing right now</text>
    <text x="${TEXT_X}" y="160" font-size="13" fill="#6f7280">play a song in ${escapeXml(source)} and it will show up here</text>
  </g>`;
  } else {
    const track = fit(state.track, TEXT_WIDTH, 26);
    const artist = fit(state.artist, TEXT_WIDTH, 15);
    const album = fit(state.album, TEXT_WIDTH, 13);
    const lyric = fit(state.lyric, TEXT_WIDTH, 17);
    const nextLyric = fit(state.nextLyric, TEXT_WIDTH, 13);
    const duration = Math.max(0, Number(state.durationMs) || 0);
    const progress = Math.max(
      0,
      Math.min(duration || Number(state.progressMs) || 0, Number(state.progressMs) || 0),
    );
    const ratio = duration > 0 ? Math.min(1, progress / duration) : 0;

    const barX = 282;
    const barWidth = 514;
    const barY = 169;
    const filled = barWidth * ratio;
    aria = `${track} by ${artist}${album ? ` from ${album}` : ""} on ${source}${
      lyric ? `, current lyric: ${lyric}` : ""
    }`;

    body = `${coverBlock(state.cover)}
  <g font-family="${FONT}">
    <text x="${TEXT_X}" y="94" font-size="26" font-weight="700" fill="#f5f5f7">${escapeXml(track)}</text>
    <text x="${TEXT_X}" y="120" font-size="15" fill="#b9bcc7">${escapeXml(artist)}</text>
    <text x="${TEXT_X}" y="141" font-size="13" fill="#6f7280">${escapeXml(album)}</text>

    <text x="${TEXT_X}" y="176" font-size="12" fill="#8b8d97">${formatTime(progress)}</text>
    <rect x="${barX}" y="${barY}" width="${barWidth}" height="5" rx="2.5" fill="#1c1f2b"/>
    ${
      filled > 0
        ? `<rect x="${barX}" y="${barY}" width="${filled.toFixed(1)}" height="5" rx="2.5" fill="#f5f5f7"/>\n    `
        : ""
    }<circle cx="${(barX + filled).toFixed(1)}" cy="${barY + 2.5}" r="4.5" fill="#ffffff"/>
    <text x="${RIGHT_X}" y="176" text-anchor="end" font-size="12" fill="#8b8d97">${formatTime(duration)}</text>

    <line x1="${TEXT_X}" y1="193" x2="${RIGHT_X}" y2="193" stroke="#1c1d26"/>
    ${
      lyric
        ? `<text x="${TEXT_X}" y="219" font-size="17" font-weight="600" fill="#f5f5f7">${escapeXml(lyric)}</text>\n    <text x="${TEXT_X}" y="243" font-size="13" fill="#6f7280">${escapeXml(nextLyric)}</text>`
        : `<text x="${TEXT_X}" y="219" font-size="14" fill="#6f7280">no lyrics for this song</text>`
    }
  </g>`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label="${escapeXml(aria)}">
  <title>${escapeXml(aria)}</title>
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0d0e14"/>
      <stop offset="1" stop-color="#090a0e"/>
    </linearGradient>
  </defs>
  <rect width="${WIDTH}" height="${HEIGHT}" rx="20" fill="url(#bg)"/>
  <rect x="0.5" y="0.5" width="${WIDTH - 1}" height="${HEIGHT - 1}" rx="19.5" fill="none" stroke="#1f2029"/>

  <g font-family="${FONT}" font-size="10" font-weight="600" letter-spacing="1.2" fill="#6f7280">
    <text x="44" y="50">NOW PLAYING</text>
  </g>
  <text x="${RIGHT_X}" y="50" text-anchor="end" font-family="${FONT}" font-size="10" fill="#565966">${escapeXml(label)}</text>

  ${body}
</svg>
`;
}

async function main() {
  const argument = process.argv.find((value) => value.startsWith("--input="));
  const inputSource = argument
    ? argument.slice("--input=".length)
    : (process.env.NOW_PLAYING_INPUT || "").trim();

  let raw = null;
  if (inputSource) {
    const text = /^https?:\/\//i.test(inputSource)
      ? await (await fetch(inputSource)).text()
      : await readFile(inputSource, "utf8");
    raw = normalizeInput(JSON.parse(text));
  } else {
    raw = await fetchSpotify();
  }

  const source = raw?.source ?? "spotify";
  const state = raw ? await enrich(raw) : { playing: false, source };
  await writeFile(OUT, buildCard(state), "utf8");

  if (!state.playing) {
    console.log(`wrote ${OUT}: nothing playing right now on ${source}`);
  } else {
    console.log(
      `wrote ${OUT}: ${state.track} - ${state.artist}${
        state.lyric ? ` | "${state.lyric}"` : " | no lyric line"
      }`,
    );
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(error?.message ?? error);
    process.exitCode = 1;
  });
}
