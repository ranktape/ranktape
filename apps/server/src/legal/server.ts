import { Hono } from 'hono';
import { config } from '../config';

/** The privacy page of a server of one's own: short, and true for every one of them. Write your own in its place if you like. */
export const serverPage = new Hono();

serverPage.get('/privacy', (c) =>
  c.html(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Privacy</title>
<style>
body{margin:0;font:17px/1.6 system-ui,sans-serif;background:#f8f8f7;color:#111}
main{max-width:600px;margin:0 auto;padding:64px 22px}
h1{font-size:28px;letter-spacing:-.02em}
a{color:inherit}
@media (prefers-color-scheme:dark){body{background:#101110;color:#eee}}
</style>
</head>
<body>
<main>
<h1>Privacy</h1>
<p>${new URL(config.appUrl).hostname} runs RankTape on a server of its own. Visits are counted without cookies, and no address of a visitor is kept. What is counted stays on this server.</p>
<p>Countries and cities come from a list kept here: <a href="https://db-ip.com">IP Geolocation by DB-IP</a>, under <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>.</p>
<p>RankTape is free software under the <a href="https://www.gnu.org/licenses/agpl-3.0.html">AGPL</a>.</p>
</main>
</body>
</html>`),
);
