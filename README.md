# NextMove

Chess training with Stockfish — play bots and friends, review games in plain English, and drill your own mistakes.

## Layout
- `app/` – the app (HTML/CSS/JS, Stockfish, data). Shared with the Claude artifact version.
- `web/` – website-only files: accounts/online shim (`web.js`), icons, manifest, licences page, headers.
- `public/` – built site (`npm run build`), served as Worker static assets.
- `src/index.js` – Cloudflare Worker: accounts, cloud save, matchmaking, and a Durable Object per online game that judges rated games.
- `app/rating.js` – NextMove Rating (Glicko-2), shared by the browser and the Worker.
- `schema.sql` – D1 schema (database `nextmove-db`).

## Commands
- `npm run dev` – build and run locally (`npx wrangler d1 execute nextmove-db --local --file schema.sql` first time).
- `npm run deploy` – build and deploy.
- `node test/rating.test.mjs` – Glicko-2 engine tests (NextMove Rating).
- `node test/online-rated.test.mjs` – rated online games end to end, against `npm run dev` (`SLOW=1` adds the server-clock flag test).

Deploys automatically from `main` via Cloudflare Workers Builds.
