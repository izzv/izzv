#!/usr/bin/env node
/**
 * Rebuilds `card.svg` from GitHub's own data.
 *
 * The profile repository only gets the SVG. This script is the source of that
 * SVG: it asks GraphQL for contributions and repository languages, then draws
 * the same card with no header. Run it from the repository root with a
 * `PROFILE_TOKEN` secret that can read the private repositories; the scheduled
 * workflow does that every morning.
 */

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const CARD = path.join(ROOT, "card.svg");
const API = "https://api.github.com/graphql";
const LOGIN = (process.env.PROFILE_LOGIN || "izzv").trim();
const TOKEN = (process.env.PROFILE_TOKEN || "").trim();

const FONT =
  "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";

const LANGUAGE_COLOURS = {
  JavaScript: "#f1e05a",
  TypeScript: "#3178c6",
  CSS: "#663399",
  HTML: "#e34c26",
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
};

const QUERY = `
  query ProfileCard($login: String!, $after: String) {
    user(login: $login) {
      contributionsCollection {
        contributionCalendar {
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

function percentText(value) {
  const percent = Number(value) || 0;
  return percent > 0 && percent < 1
    ? `${percent.toFixed(1)}%`
    : `${Math.round(percent)}%`;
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

  const days = (user.contributionsCollection?.contributionCalendar?.weeks ?? []).flatMap(
    (week) => week.contributionDays ?? [],
  );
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
  let cursor = (counts.get(end) ?? 0) > 0 ? end : shiftDate(end, -1);
  let streak = 0;
  while ((counts.get(cursor) ?? 0) > 0) {
    streak += 1;
    cursor = shiftDate(cursor, -1);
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
  if (!languages.length) {
    languages.push({ name: "no public languages", pct: 0, colour: "#6e6e78" });
  }

  return {
    week,
    average: month / 30,
    streak,
    topLanguage: ordered[0]?.[0] ?? "no public languages",
    languages,
  };
}

export function buildCard(stats) {
  const week = Number(stats?.week) || 0;
  const average = Number(stats?.average) || 0;
  const streak = Number(stats?.streak) || 0;
  const topLanguage = escapeXml(stats?.topLanguage || "no public languages");
  const languages = (stats?.languages ?? []).slice(0, 4);
  const averageText = average.toFixed(1);
  const streakText = `${streak} day${streak === 1 ? "" : "s"}`;
  const aria = escapeXml(
    `${LOGIN}'s GitHub stats: ${number.format(week)} contributions this week, ${averageText} per day, a ${streak}-day streak, top language ${topLanguage}`,
  );

  const rows = languages
    .map((row, index) => {
      const y = 166 + index * 32;
      const width = Math.max(
        row.pct > 0 ? 8 : 0,
        Math.round(560 * Math.min(100, Math.max(0, Number(row.pct) || 0)) / 100),
      );
      return [
        `    <circle cx="50" cy="${y}" r="5" fill="${row.colour || "#6e6e78"}"/>`,
        `    <text x="66" y="${y + 5}">${escapeXml(row.name)}</text>`,
        `    <rect x="210" y="${y - 7}" width="560" height="8" rx="4" fill="#1b1b22"/>`,
        `    <rect x="210" y="${y - 7}" width="${width}" height="8" rx="4" fill="${row.colour || "#6e6e78"}"/>`,
        `    <text x="856" y="${y + 5}" text-anchor="end" fill="#8b8d97">${percentText(row.pct)}</text>`,
      ].join("\n");
    })
    .join("\n");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="288" viewBox="0 0 900 288" role="img" aria-label="${aria}">
  <rect width="900" height="288" rx="18" fill="#0d0d11"/>
  <rect x="0.5" y="0.5" width="899" height="287" rx="17.5" fill="none" stroke="#1f1f27"/>

  <g font-family="${FONT}">
    <text x="44" y="32" font-size="11" font-weight="600" letter-spacing="1.4" fill="#6e6e78">THIS WEEK</text>
    <text x="44" y="70" font-size="30" font-weight="700" fill="#f5f5f7">${number.format(week)}</text>
    <text x="44" y="92" font-size="12" fill="#6e6e78">contributions</text>

    <text x="250" y="32" font-size="11" font-weight="600" letter-spacing="1.4" fill="#6e6e78">DAILY AVERAGE</text>
    <text x="250" y="70" font-size="30" font-weight="700" fill="#f5f5f7">${averageText}</text>
    <text x="250" y="92" font-size="12" fill="#6e6e78">per day</text>

    <text x="456" y="32" font-size="11" font-weight="600" letter-spacing="1.4" fill="#6e6e78">CURRENT STREAK</text>
    <text x="456" y="70" font-size="30" font-weight="700" fill="#f5f5f7">${streakText}</text>
    <text x="456" y="92" font-size="12" fill="#6e6e78">in a row</text>

    <text x="662" y="32" font-size="11" font-weight="600" letter-spacing="1.4" fill="#6e6e78">TOP LANGUAGE</text>
    <text x="662" y="70" font-size="26" font-weight="700" fill="#f5f5f7">${topLanguage}</text>
    <text x="662" y="92" font-size="12" fill="#6e6e78">by bytes</text>
  </g>

  <line x1="32" y1="116" x2="868" y2="116" stroke="#1f1f27"/>

  <text x="44" y="144" font-family="${FONT}" font-size="11" font-weight="600" letter-spacing="1.4" fill="#6e6e78">LANGUAGES</text>

  <g font-family="${FONT}" font-size="13" fill="#c9c9d1">
${rows}
  </g>

  <text x="32" y="278" font-family="${FONT}" font-size="11" fill="#55555f">github.com/${escapeXml(LOGIN)}</text>
  <text x="868" y="278" text-anchor="end" font-family="${FONT}" font-size="11" fill="#55555f">mostly private work</text>
</svg>
`;
}

async function main() {
  const argument = process.argv.find((value) => value.startsWith("--input="));
  const input = argument?.slice("--input=".length);

  if (!input && !TOKEN) {
    console.warn(
      "PROFILE_TOKEN is not set; leaving card.svg unchanged. Add a token with private repository read access to let the workflow refresh it.",
    );
    return;
  }

  const stats = input
    ? JSON.parse(await readFile(input, "utf8"))
    : await collectStats();

  await writeFile(CARD, buildCard(stats), "utf8");
  console.log(
    `wrote ${CARD}: ${number.format(stats.week)} this week, ${Number(stats.average).toFixed(1)}/day, ${stats.streak}-day streak, ${stats.topLanguage}`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error?.message ?? error);
    process.exitCode = 1;
  });
}
