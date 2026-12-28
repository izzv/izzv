#!/usr/bin/env node
/**
 * Rebuilds `card.svg` from GitHub's own data.
 *
 * The profile repository only gets the SVG. This script is the source of that
 * SVG: it asks GraphQL for contributions and repository languages, then draws
 * the card with no header. Run it from the repository root:
 *
 *   node scripts/profile-card.mjs
 *
 * It reads PROFILE_TOKEN first, then GITHUB_TOKEN. GITHUB_TOKEN only sees
 * public data; PROFILE_TOKEN should be a personal access token that can read
 * private repositories so private work is counted too.
 */

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const CARD = path.join(ROOT, "card.svg");
const API = "https://api.github.com/graphql";
const LOGIN = (process.env.PROFILE_LOGIN || "izzv").trim();
const TAGLINE = "discord bots and small web things";
const PROFILE_TOKEN = (process.env.PROFILE_TOKEN || "").trim();
const FALLBACK_TOKEN = (process.env.GITHUB_TOKEN || "").trim();
const TOKEN = PROFILE_TOKEN || FALLBACK_TOKEN;

const FONT =
  "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";

const WEEKS_SHOWN = 26;

const LANGUAGE_COLOURS = {
  JavaScript: "#f1e05a",
  TypeScript: "#3178c6",
  CSS: "#663399",
  HTML: "#e34c26",
  MDX: "#fcb32c",
  Python: "#3572a5",
  Shell: "#89e051",
  Vue: "#41b883",
  Svelte: "#ff3e00",
  Java: "#b07219",
  Ruby: "#701516",
  Go: "#00add8",
  Rust: "#dea584",
  PHP: "#4f5d95",
  "C++": "#f34b7d",
  C: "#555555",
  "C#": "#178600",
  "Jupyter Notebook": "#da5b0b",
  GLSL: "#5686a5",
  Dockerfile: "#384d54",
  PowerShell: "#2f6fb3",
  Batchfile: "#c1f12e",
  VBScript: "#15dcdc",
  Swift: "#f05138",
  Kotlin: "#a97bff",
  Astro: "#ff5a03",
};

const HEAT_COLOURS = ["#15161e", "#1e2c4f", "#2c4b93", "#4a78d8", "#86b0ff"];
const MONTHS_SHORT = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const MONTHS_LONG = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

const QUERY = `
  query ProfileCard($login: String!, $after: String) {
    user(login: $login) {
      name
      contributionsCollection {
        contributionCalendar {
          totalContributions
          weeks {
            contributionDays {
              date
              contributionCount
            }
          }
        }
      }
      repositories(
        first: 100
        after: $after
        ownerAffiliations: OWNER
        isFork: false
      ) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
            edges {
              size
              node {
                name
              }
            }
          }
        }
      }
    }
  }
`;

const escapeXml = (value) =>
  String(value ?? "").replace(
    /[<>&"']/g,
    (character) =>
      ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[
        character
      ],
  );

function shiftDate(iso, days) {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const number = new Intl.NumberFormat("en-US");

function dateText(iso) {
  const date = new Date(`${iso}T00:00:00Z`);
  return `${MONTHS_LONG[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}`;
}

async function graphql(variables) {
  const response = await fetch(API, {
    method: "POST",
    headers: {
      authorization: `bearer ${TOKEN}`,
      "content-type": "application/json",
      "user-agent": "izzv-profile-card",
    },
    body: JSON.stringify({ query: QUERY, variables }),
  });

  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.errors?.length) {
    const detail = body.errors?.map((error) => error.message).join("; ");
    throw new Error(detail || `GitHub answered HTTP ${response.status}`);
  }
  return body.data;
}

async function collectStats() {
  const first = await graphql({ login: LOGIN, after: null });
  const user = first?.user;
  if (!user) throw new Error(`GitHub could not find the user ${LOGIN}.`);

  const repositories = [...(user.repositories?.nodes ?? [])];
  let page = user.repositories?.pageInfo;
  while (page?.hasNextPage) {
    const next = await graphql({ login: LOGIN, after: page.endCursor });
    repositories.push(...(next?.user?.repositories?.nodes ?? []));
    page = next?.user?.repositories?.pageInfo;
  }

  const calendar = user.contributionsCollection?.contributionCalendar;
  const days = (calendar?.weeks ?? []).flatMap((week) => week.contributionDays ?? []);
  const counts = new Map(
    days.map((day) => [String(day.date), Number(day.contributionCount) || 0]),
  );
  const dates = [...counts.keys()].sort();
  const today = new Date().toISOString().slice(0, 10);
  const end = counts.has(today) ? today : dates.at(-1) ?? today;

  const sumFrom = (start) => {
    let total = 0;
    for (let offset = 0; offset < start; offset += 1) {
      total += counts.get(shiftDate(end, -offset)) ?? 0;
    }
    return total;
  };

  const week = sumFrom(7);
  const month = sumFrom(30);

  let streak = 0;
  let cursor = (counts.get(end) ?? 0) > 0 ? end : shiftDate(end, -1);
  while ((counts.get(cursor) ?? 0) > 0) {
    streak += 1;
    cursor = shiftDate(cursor, -1);
  }

  let bestStreak = 0;
  let run = 0;
  let previous = null;
  for (const date of dates) {
    if ((counts.get(date) ?? 0) <= 0) {
      run = 0;
      previous = date;
      continue;
    }
    const adjacent = previous !== null && shiftDate(previous, 1) === date;
    run = adjacent ? run + 1 : 1;
    if (run > bestStreak) bestStreak = run;
    previous = date;
  }

  const endWeekday = new Date(`${end}T00:00:00Z`).getUTCDay();
  const start = shiftDate(end, -endWeekday - (WEEKS_SHOWN - 1) * 7);
  const span = Math.round(
    (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000,
  );
  const activity = [];
  for (let offset = 0; offset <= span; offset += 1) {
    const date = shiftDate(start, offset);
    activity.push({ date, count: counts.get(date) ?? 0 });
  }

  const totals = new Map();
  for (const repository of repositories) {
    for (const edge of repository.languages?.edges ?? []) {
      const name = edge.node?.name;
      const size = Number(edge.size) || 0;
      if (name && size) totals.set(name, (totals.get(name) ?? 0) + size);
    }
  }

  const totalBytes = [...totals.values()].reduce((sum, size) => sum + size, 0);
  const ordered = [...totals.entries()].sort((left, right) => right[1] - left[1]);
  const chosen = ordered.slice(0, 3);
  const covered = chosen.reduce((sum, [, size]) => sum + size, 0);
  const languages = chosen.map(([name, size]) => ({
    name,
    pct: totalBytes ? (size / totalBytes) * 100 : 0,
    colour: LANGUAGE_COLOURS[name] ?? "#6e6e78",
  }));

  if (totalBytes > covered) {
    languages.push({
      name: "other",
      pct: ((totalBytes - covered) / totalBytes) * 100,
      colour: "#6e6e78",
    });
  }

  return {
    name: user.name || LOGIN,
    login: LOGIN,
    private: Boolean(PROFILE_TOKEN),
    updated: end,
    year: Number(calendar?.totalContributions) || 0,
    week,
    average: month / 30,
    streak,
    bestStreak,
    topLanguage: ordered[0]?.[0] ?? "none yet",
    languages,
    activity,
  };
}

export function buildCard(stats) {
  const displayName = String(stats?.name || LOGIN);
  const login = escapeXml(stats?.login || LOGIN);
  const name = escapeXml(displayName);
  const updated = stats?.updated || new Date().toISOString().slice(0, 10);
  const year = Number(stats?.year) || 0;
  const week = Number(stats?.week) || 0;
  const average = Number(stats?.average) || 0;
  const streak = Number(stats?.streak) || 0;
  const bestStreak = Number(stats?.bestStreak) || 0;
  const topLanguage = String(stats?.topLanguage || "none yet");
  const activity = Array.isArray(stats?.activity) ? stats.activity : [];
  const averageText = average.toFixed(1);
  const daysText = (value) => `${value} day${value === 1 ? "" : "s"}`;

  const rows = (stats?.languages ?? []).slice(0, 4).map((row) => ({
    name: String(row.name ?? ""),
    colour: row.colour || "#6e6e78",
    pct: Math.max(0, Math.min(100, Number(row.pct) || 0)),
  }));
  for (const row of rows) row.round = Math.round(row.pct);
  if (rows.length) {
    const diff = 100 - rows.reduce((sum, row) => sum + row.round, 0);
    const biggest = rows.reduce(
      (best, row, index) => (row.pct > rows[best].pct ? index : best),
      0,
    );
    rows[biggest].round = Math.max(0, rows[biggest].round + diff);
  }
  if (!rows.length) rows.push({ name: "no languages yet", colour: "#6e6e78", pct: 0, round: 0 });

  const gridX = 44;
  const gridY = 264;
  const pitch = 17;
  const cell = 13;
  const cells = [];
  const labels = [];
  let columns = 0;

  if (activity.length) {
    const start = activity[0].date;
    const startMs = Date.parse(`${start}T00:00:00Z`);
    let lastMonth = -1;
    for (const day of activity) {
      const offset = Math.round((Date.parse(`${day.date}T00:00:00Z`) - startMs) / 86400000);
      if (offset < 0) continue;
      const column = Math.floor(offset / 7);
      const row = offset % 7;
      columns = Math.max(columns, column + 1);
      const count = Number(day.count) || 0;
      const level = count <= 0 ? 0 : count < 10 ? 1 : count < 30 ? 2 : count < 60 ? 3 : 4;
      cells.push(
        `<rect x="${gridX + column * pitch}" y="${gridY + row * pitch}" width="${cell}" height="${cell}" rx="3" fill="${HEAT_COLOURS[level]}"/>`,
      );
    }
    for (let column = 0; column < columns; column += 1) {
      const date = shiftDate(start, column * 7);
      const month = new Date(`${date}T00:00:00Z`).getUTCMonth();
      if (month !== lastMonth) {
        labels.push(
          `<text x="${gridX + column * pitch}" y="${gridY - 10}" font-size="9" font-weight="600" letter-spacing="0.8" fill="#565966">${MONTHS_SHORT[month]}</text>`,
        );
        lastMonth = month;
      }
    }
  }

  const gridRight = gridX + (columns || WEEKS_SHOWN) * pitch - (pitch - cell);

  const statColumns = [
    { label: "CONTRIBUTIONS", value: number.format(year), sub: "last 12 months" },
    { label: "THIS WEEK", value: number.format(week), sub: "last 7 days" },
    { label: "DAILY AVERAGE", value: averageText, sub: "last 30 days" },
    { label: "CURRENT STREAK", value: daysText(streak), sub: "in a row" },
    { label: "BEST STREAK", value: daysText(bestStreak), sub: "this year" },
  ];
  const statSvg = statColumns
    .map((stat, index) => {
      const x = 44 + index * 162;
      return [
        `<text x="${x}" y="132" font-size="10" font-weight="600" letter-spacing="1.2" fill="#6f7280">${stat.label}</text>`,
        `<text x="${x}" y="168" font-size="28" font-weight="700" fill="#f5f5f7">${escapeXml(stat.value)}</text>`,
        `<text x="${x}" y="188" font-size="11" fill="#6f7280">${escapeXml(stat.sub)}</text>`,
      ].join("\n");
    })
    .join("\n");

  const langSvg = rows
    .map((row, index) => {
      const top = gridY + index * 30;
      const width = row.pct > 0 ? Math.max(6, (336 * row.pct) / 100) : 0;
      return [
        `<circle cx="525" cy="${top + 5}" r="5" fill="${row.colour}"/>`,
        `<text x="540" y="${top + 9}" font-size="13" fill="#d5d7de">${escapeXml(row.name)}</text>`,
        `<text x="856" y="${top + 9}" text-anchor="end" font-size="12" fill="#8b8d97">${row.round}%</text>`,
        `<rect x="520" y="${top + 16}" width="336" height="7" rx="3.5" fill="#171821"/>`,
        width > 0
          ? `<rect x="520" y="${top + 16}" width="${width.toFixed(1)}" height="7" rx="3.5" fill="${row.colour}"/>`
          : "",
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n");

  const privateStats = Boolean(stats?.private);
  const footerLeft = privateStats
    ? "mostly private work · refreshed daily"
    : "public data only · add PROFILE_TOKEN secret";
  const initial = escapeXml(displayName.trim().charAt(0).toUpperCase() || "?");
  const aria = escapeXml(
    `${displayName} (@${login}) on GitHub: ${number.format(year)} contributions in the last 12 months, ${number.format(week)} this week, ${averageText} per day over the last 30 days, a ${streak}-day current streak with a best of ${bestStreak} days, top language ${topLanguage}`,
  );

  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="436" viewBox="0 0 900 436" role="img" aria-label="${aria}">
  <title>${aria}</title>
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0d0e14"/>
      <stop offset="1" stop-color="#090a0e"/>
    </linearGradient>
  </defs>
  <rect width="900" height="436" rx="20" fill="url(#bg)"/>
  <rect x="0.5" y="0.5" width="899" height="435" rx="19.5" fill="none" stroke="#1f2029"/>

  <g font-family="${FONT}">
    <circle cx="68" cy="58" r="25" fill="#12141c" stroke="#262a38"/>
    <text x="68" y="67" text-anchor="middle" font-size="22" font-weight="700" fill="#86b0ff">${initial}</text>
    <text x="108" y="53" font-size="24" font-weight="700" fill="#f5f5f7">${name}</text>
    <text x="108" y="76" font-size="13" fill="#8b8d97">@${login} · ${TAGLINE}</text>
    <text x="856" y="54" text-anchor="end" font-size="12" fill="#6f7280">github.com/${login}</text>
  </g>

  <line x1="32" y1="102" x2="868" y2="102" stroke="#1c1d26"/>

  <g font-family="${FONT}">
${statSvg}
  </g>

  <line x1="32" y1="208" x2="868" y2="208" stroke="#1c1d26"/>

  <g font-family="${FONT}">
    <text x="44" y="238" font-size="10" font-weight="600" letter-spacing="1.2" fill="#6f7280">ACTIVITY</text>
    <text x="${gridRight}" y="238" text-anchor="end" font-size="10" fill="#565966">last ${WEEKS_SHOWN} weeks</text>
${labels.join("\n")}
${cells.join("\n")}
    <text x="520" y="238" font-size="10" font-weight="600" letter-spacing="1.2" fill="#6f7280">LANGUAGES</text>
    <text x="856" y="238" text-anchor="end" font-size="10" fill="#565966">by bytes</text>
${langSvg}
  </g>

  <line x1="32" y1="398" x2="868" y2="398" stroke="#1c1d26"/>
  <g font-family="${FONT}" font-size="11" fill="#565966">
    <text x="32" y="418">${footerLeft}</text>
    <text x="868" y="418" text-anchor="end">updated ${dateText(updated)}</text>
  </g>
</svg>
`;
}

async function main() {
  const argument = process.argv.find((value) => value.startsWith("--input="));
  const input = argument?.slice("--input=".length);

  if (!input && !TOKEN) {
    console.warn(
      "No token is set; leaving card.svg unchanged. Set PROFILE_TOKEN to a token with private repository read access so private work is counted.",
    );
    return;
  }
  if (!input && !PROFILE_TOKEN && FALLBACK_TOKEN) {
    console.warn(
      "PROFILE_TOKEN is not set. Using GITHUB_TOKEN, so private contributions and private repositories are not counted. Add a PROFILE_TOKEN secret to include them.",
    );
  }

  const stats = input ? JSON.parse(await readFile(input, "utf8")) : await collectStats();

  await writeFile(CARD, buildCard(stats), "utf8");
  console.log(
    `wrote ${CARD}: ${number.format(stats.week ?? 0)} this week, ${Number(stats.average ?? 0).toFixed(1)}/day, ${stats.streak ?? 0}-day streak, top language ${stats.topLanguage ?? "none"}`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error?.message ?? error);
    process.exitCode = 1;
  });
}
