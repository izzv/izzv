#!/usr/bin/env node
/**
 * One-time helper that prints a SPOTIFY_REFRESH_TOKEN for scripts/now-playing.mjs.
 *
 * 1. Create an app at https://developer.spotify.com/dashboard
 * 2. In the app settings, add this Redirect URI: http://127.0.0.1:8888/callback
 * 3. Run it with your app values:
 *      SPOTIFY_CLIENT_ID=... SPOTIFY_CLIENT_SECRET=... node scripts/spotify-auth.mjs
 * 4. Open the printed link, approve access, and copy the refresh token into the
 *    SPOTIFY_REFRESH_TOKEN repository secret.
 */
import http from "node:http";
import { randomBytes } from "node:crypto";

const PORT = 8888;
const REDIRECT = `http://127.0.0.1:${PORT}/callback`;
const SCOPES = "user-read-currently-playing user-read-playback-state";

const clientId = (process.env.SPOTIFY_CLIENT_ID || "").trim();
const clientSecret = (process.env.SPOTIFY_CLIENT_SECRET || "").trim();
if (!clientId || !clientSecret) {
  console.error("Set SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET first.");
  process.exit(1);
}

const expectedState = randomBytes(12).toString("hex");

const finish = (server, code, message) => {
  console.error(message);
  server.close();
  process.exitCode = code;
};

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, REDIRECT);
  if (url.pathname !== "/callback") {
    response.writeHead(404, { "content-type": "text/plain" }).end("Not found.");
    return;
  }

  const error = url.searchParams.get("error");
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (error || !code || state !== expectedState) {
    response
      .writeHead(400, { "content-type": "text/plain" })
      .end(`Spotify said: ${error || "bad callback"}. You can close this tab.`);
    finish(server, 1, `Auth failed: ${error || "bad callback"}`);
    return;
  }

  const token = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT,
    }),
  })
    .then((res) => res.json())
    .catch(() => ({}));

  if (!token.refresh_token) {
    response
      .writeHead(500, { "content-type": "text/plain" })
      .end("Could not get a refresh token. See the terminal.");
    finish(
      server,
      1,
      `Spotify error: ${token.error_description || token.error || "no refresh token"}`,
    );
    return;
  }

  response
    .writeHead(200, { "content-type": "text/plain" })
    .end("Done. Copy the refresh token from the terminal, then close this tab.");
  console.log(`\nSPOTIFY_REFRESH_TOKEN=${token.refresh_token}\n`);
  server.close();
});

server.listen(PORT, "127.0.0.1", () => {
  const query = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: REDIRECT,
    scope: SCOPES,
    state: expectedState,
  });
  console.log("Open this link in a browser and approve access:\n");
  console.log(`https://accounts.spotify.com/authorize?${query}\n`);
  console.log(`Waiting for Spotify to call ${REDIRECT} ...`);
});
