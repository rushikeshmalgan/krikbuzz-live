# Krikbuzz Live

Real-time cricket match centre with AI (AccioJob India AI Open, Round 2). Scored by automated tests against a fixed API contract, then a 20-minute AI walkthrough of the code with the author.

## Docs and precedence
- `docs/PRD.md`: what and why. Wins on behaviour.
- `docs/API_SPEC.md`: endpoint contract. **[contract] items are fixed: never rename a path, field or response shape.**
- `docs/DB_SCHEMA.md`: tables and constraints. Changes only through a new migration.
- `ARCHITECTURE.md` (repo root): how, the data model, plus the decision log.
- `docs/TASKS.md`: the work, one task at a time.

## Commands
- `npm run dev` (server: apps/server, web: apps/web)
- `npm run migrate`, `npm run seed`
- `npm run admin:reset-password` (sets the admin's password from `ADMIN_EMAIL` and `ADMIN_PASSWORD`, on the database in `DATABASE_URL`)
- `npm test`, `npm run lint`, `npm run typecheck`, `npm run build`
- `npx tsx apps/server/src/scripts/load-ws.ts wss://<api-host>/ws?matchId=demo 50` (load test)

## Conventions
- TypeScript strict. Zod validates every request body and query, and env vars at startup.
- Errors: throw `AppError(status, code, message)`; one middleware returns `{ "error": { "code", "message" } }`. No stack traces in responses.
- Parameterised SQL only (`pg`), no string-built queries.
- Pure logic (simulator engine, scoring, buckets, rate limiter) in pure functions with unit tests.
- Broadcast only after the database commit.
- Explicit semicolons; never put `return` on its own line before its value.

## Rules for the agent
1. Work on one task from TASKS.md. Show a plan first and wait for approval.
2. No code is reserved any more. The reconnect replay (`realtime/replay.ts`, with the hub's buffering) was written by Claude (chat) and reviewed by the author. The author designed the prediction lock (T-009); Claude Code wrote it.
3. Ask before adding a library, changing the schema or changing any API shape.
4. Never commit secrets. `.env` stays ignored; `.env.example` holds names only.
5. Never run `git reset --hard`, `git clean -fd` or `git push --force` without explicit approval.
6. After each task: run typecheck, lint, tests and build, show the real output, and say what was and wasn't verified.
7. Explain non-obvious code in plain words: the author must defend every line in the walkthrough.
