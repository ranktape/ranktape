# Security

Please don't open a public issue for a security hole. Write to support@ranktape.com with what you found and how to see it. You get an answer within three days, and your name in the release notes if you want it.

The newest release gets the fixes. `./update.sh` brings it.

## Running it safely

- Keep `.env` to yourself. `APP_SECRET` locks the keys of everything you connect.
- Use a domain with https. Sign-in cookies are only sent over it.
- Postgres and ClickHouse listen inside Docker only. Leave it so.
- Sign-up closes after the first account. `SIGNUP_OPEN=1` opens it to everybody.
