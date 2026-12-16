# Backline

Backline is a mobile app for independent bands. Bands use it to book shows with venues and
other bands. Fans use it to find local shows and follow their favorite bands.

| Folder | What it is |
|---|---|
| `backend/` | Express + TypeScript API, Prisma, PostgreSQL |
| `frontend/backline/` | React Native app (Expo, expo-router) |
| `ranking/` | Optional Python service for learned search and feed ranking ([README](ranking/README.md)) |

Read [CONTRIBUTING.md](CONTRIBUTING.md) before you change the backend. It covers the testing
and authorization rules every change has to follow.

## Prerequisites

- Node.js 22+
- Docker Desktop, to run Postgres
- Expo Go on your phone ([iOS](https://apps.apple.com/app/expo-go/id982107779) /
  [Android](https://play.google.com/store/apps/details?id=host.exp.exponent)). The app uses
  Expo SDK 57, so install the current Expo Go from the store.
- Optional: Python 3.11+ for the ranking service

## 1. Backend

```bash
cd backend
npm install
cp .env.example .env        # then fill in JWT_SECRET and the POSTGRES_* values
```

In `.env`, make `DATABASE_URL` use the same user, password and database as `POSTGRES_*`, for example
`postgresql://backline:<password>@localhost:5432/backline`.

```bash
docker compose up -d        # starts Postgres on localhost:5432
npx prisma migrate deploy   # creates the tables
npx prisma generate         # builds the Prisma client into backend/generated/
npm run seed:test           # optional: test accounts across several Texas cities
npm run dev                 # API on http://localhost:3000
```

The seed gives every account the password `password`.
[backend/scripts/seed/ACCOUNTS.md](backend/scripts/seed/ACCOUNTS.md) lists the usernames.

### Running the tests

The tests use their own database. Create it once, then point `.env.test` at it:

```bash
docker compose exec postgres createdb -U backline backline_test
cp .env.example .env.test   # set DATABASE_URL to .../backline_test
npm run test:db             # applies migrations to the test database
npm run verify              # typecheck + full suite (required before a change is done)
npm run hooks:install       # optional: run the suite before every push
```

## 2. Frontend on Expo Go

Your phone and your computer have to be on the **same Wi-Fi network**.

1. **Point the app at your computer.** A phone can't reach `localhost`. Set `BASE_URL` in
   [frontend/backline/services/api.ts](frontend/backline/services/api.ts) to your
   computer's LAN IP:
   ```ts
   export const BASE_URL = "http://192.168.1.50:3000"
   ```
   To find the IP, run `ipconfig` on Windows and read the **Wireless LAN adapter Wi-Fi** IPv4
   address, not a vEthernet/WSL one. On macOS, run `ipconfig getifaddr en0`. The IP changes
   when you switch networks, so update it then. Don't commit your IP.

2. **Start the app:**
   ```bash
   cd frontend/backline
   npm install
   npx expo start
   ```

3. **Open it on your phone.** On iOS, scan the QR code with the Camera app. On Android,
   scan it from inside Expo Go. Press `r` in the terminal to reload and `j` to open the
   debugger.

### If the app can't reach the API

- Check that `npm run dev` is running and that `BASE_URL` matches your current Wi-Fi IP.
- Open `http://<your-ip>:3000` in your phone's browser. If it doesn't load, the problem is
  the network, not the app.
- **Windows firewall:** the first time Node runs, allow it on **private networks**, or add an
  inbound rule for TCP port 3000.
- Campus and public Wi-Fi often block traffic between devices. If yours does, use a phone
  hotspot, or run `npx expo start --tunnel`. The tunnel only covers the Expo bundle, so the
  API still has to be reachable at `BASE_URL`.
- If Expo Go says the project needs a different SDK version, update Expo Go from the store.

### Other targets

```bash
npx expo start --web        # browser at http://localhost:8081
npx expo start --android    # Android emulator
npx expo start --ios        # iOS simulator (macOS only)
```

For the web build and simulators on the same machine, `BASE_URL` can be `http://localhost:3000`.

## 3. Ranking service (optional)

Search and the Home feed work without it: the backend falls back to its built-in heuristic
ranking. To try the learned rankers, follow [ranking/README.md](ranking/README.md) and set
`RANKING_URL="http://127.0.0.1:8700"` in `backend/.env`. In dev builds, the
Learned / Legacy pill on search and the Home feed switches between the two.

## Conventions

- [Conventional commits](https://www.conventionalcommits.org/) (`feat(scope): ...`, `fix: ...`).
- Write tests first. Never weaken an existing test to make a change pass.
- Keep secrets in `.env` files. They are gitignored, and `.env.example` documents every key.
