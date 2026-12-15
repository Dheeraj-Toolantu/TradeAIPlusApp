# TradeAI+ · PDL-BF mobile

A mobile-first algo trading app for **PDL-BF: Previous Day / 4H Low Breakdown Failure**, built with
Node.js (Express) and React. It runs the **same strategy logic** as TradePlusAI and uses the **same
Firestore database**.

## Screens
Use the bottom tab bar to switch screens. **Scanner** is the home screen.

| Tab | What it shows |
|---|---|
| **Scanner** (home) | Today's P&L (realised + unrealised), the auto-execute switch, open positions (SL/target bar, T1/T2 ladder, Exit) and the live scanner for NIFTY / BANKNIFTY / SENSEX |
| **Signals** | Confirmed breakdown failures with entry validation, plus the alert feed |
| **Sweep** | The **Sweep Reversal** scalper strategy on NIFTY / BANKNIFTY / SENSEX: live levels, setups and decisions, auto-enter (paper), its own journal and settings, and the **Backtest** (15–90 days per index) |
| **Journal** | Performance (net P&L, win rate, profit factor, drawdown, by level / trade), the trade log, CSV export and **Replay recent days** |
| **Settings** | Every strategy parameter (saved to `settings/pdlBfConfig`) and the engine / feed status |

## Same strategy as TradePlusAI
These files were copied from TradePlusAI (only import paths differed). Since then this app has added
two settings of its own: same-candle confirmation per index, and the OI confirmation below.

- `server/src/strategy/pdl-bf-engine.ts` contains the levels, the state machine, entry validation, sizing and strike scoring.
- `server/src/strategy/pdl-bf-journal.ts` and `pdl-bf-backtest.ts` handle the journal, performance and the replay.
- `server/src/paper/smart-scalper.ts` and `scalper-trail.ts` handle the paper fills, the fixed stop and target, the trade 2 T1/T2 ladder, trailing and square-off.
- `server/src/pdl-bf/journal-store.ts` and `server/src/lib/firestore-orders.ts` are the Firestore persistence.

The runner, exit monitor and auto-trader are ported with only their data sources changed: they call
Groww directly instead of the Next.js routes. TradePlusAI's PDL-BF test suites are ported to
`server/test`. That includes the 4,000-session check of the engine against an independent
re-implementation of the rules. Run them with `npm test`.

### Confirmation candle: green, no doji, good volume
A completed candle closing back above the level confirms only when it is a strong candle:
- **green:** close above open;
- **not a doji:** body at least 30% of its high-low range;
- **good volume:** at least 1× the average of the 5 candles before it, from any day, so the 09:15
  candle is compared with the previous session's last candles.

A close above the level that fails any of these does not confirm. The setup keeps waiting for a
strong close, and its event log says which check failed. This covers same-candle sweeps, both levels,
trade 1 (5m), trade 2 (1m) and the backtest. All three values are in Settings → Confirmation candle.

### OI confirmation (per index: Off / Advisory / Required)
- **What it reads:** each confirmed setup gets an open-interest reading from the breakdown to the
  confirmation close (`server/src/strategy/pdl-bf-oi.ts`). The patterns are:
  - price up with OI down: **short covering** (trapped sellers buying back);
  - OI up: **long buildup**;
  - OI up in the dip and still up: **writers still adding**.
- **The opposite option:** the same strike's opposite option is also checked: writers adding while its
  price falls, or an **IV spike** when both premiums rise.
- **Verdict:** *supports* (short covering or long buildup), *against* (writers adding or IV spike),
  *neutral*, or *n/a* when there is no OI data.
- **Where the OI comes from:** the option chain on every scan (sampled every 15 s), plus Groww's candles
  when they carry an OI column.
- **Advisory** (the default) records the reading on the signal, in the alert and notification, and in
  the journal (columns `oiVerdict`, `oiPattern`, `oiChangePct`, …). It never blocks a trade. Journal →
  Performance shows the win rate by OI reading.
- **Required** enters only when the reading *supports* the trade.
- Not in the backtest: past OI is not available.

## Sweep Reversal (scalper strategy)
Ported from TradePlusAI's NIFTY Sweep Reversal (v5.0 spec) and extended to **NIFTY, BANKNIFTY and
SENSEX**. It trades failed breaks of a level on the **index's** 5-minute candles:

| Setup | Level swept | Trade |
|---|---|---|
| CALL-PDL / CALL-4H-L | price trades below the previous day low / previous 4H low, then a completed candle closes back above it | buy CALL |
| PUT-PDH / PUT-4H-H | price trades above the previous day high / previous 4H high, then a completed candle closes back below it | buy PUT |

- **Gates on the reclaim candle:** sweep depth 0.15–0.75 ATR; close beyond SMA50 and session VWAP;
  body ≥ 50% of the range in the trade's direction; relative volume ≥ 1.2× (near-month futures volume).
- **Entry:** a break of the reclaim candle's high / low (+ a buffer) within 3 candles. No chasing past 0.15 ATR.
- **Feasibility:** stop = sweep extreme ± 0.15 ATR. Target = the next level − 0.1 ATR. It needs ≥ 1.5 ATR
  of room and ≥ 2R.
- **Strike:** India VIX regime and Greeks pick an ITM option (|delta| ≈ 0.55–0.75). With no fresh VIX, there is no trade.
- **Management on the index:** breakeven at +1R, a 2×ATR trail from +1.5R, the target, and an exit at 15:15.
  The premium stop is the backstop.
- **Per index:** BANKNIFTY and SENSEX scale only the parameters in index points (trigger buffer, max
  risk, breakeven cushion), which are editable in Sweep → Settings. Each index keeps its own limits
  (3 trades, 2 consecutive losses, cooldown) and runs one position at a time. PDL-BF trades run alongside.
- **Paper only.** It runs every minute in market hours on the trading phone (or server). Setups are placed only
  with **Auto-enter** on.
- **Storage:** Firestore `sweepRevMobileJournal`, `sweepRevMobileDecisions` and `settings/sweepRevMobileConfig`.
  These are separate from the web app's Sweep Reversal. Positions are tagged `[TradeAI+]`, and this app manages only its own.
- **Backtest** (Sweep → Backtest): choose NIFTY, BANKNIFTY or SENSEX and 15 to 90 days.
  - **Method:** the live engine is replayed over Groww's 5-minute index candles, one completed candle at a time. Daily limits apply as live.
  - **Results:** index points and R, a ₹ estimate for one lot at |delta| 0.65, the breakdown by setup and direction, and why sweeps did not trade.
  - **Limits:** there is no VIX or strike filter, because past chains are not available. Volume comes from the futures Groww still lists.

## Run
```bash
npm install
cp .env.example server/.env   # add Groww credentials
npm run dev                   # API :4000 + app :5173 (open on your phone via your LAN IP)
```
Production: `npm run build && npm start`. The server serves the built app on `PORT`. On a phone,
use "Add to Home Screen" to install it as an app.

## ⚠️ One engine at a time
This server and the TradePlusAI web app share the same database. Only one of them should auto-execute
PDL-BF, or the same setup can be placed twice. To run this app alongside an active web engine, set
`ENGINE=off` (viewer mode). This app's auto-execute switch is stored separately in
`settings/pdlBfMobileAutoTrader`. This app also restores and manages only PDL-BF positions and its own Sweep Reversal positions. All
trading is **paper** only.

## Hosting on Firebase
- **Firebase Hosting** serves the mobile app at `https://tradeai-pdlbf.web.app`.
- `/api/**` is forwarded to the trading server on **Cloud Run** (`tradeai-pdlbf`, Mumbai `asia-south1`).
- Cloud Run keeps exactly one instance always on, with CPU always allocated. The exit monitor and the
  auto-trader run inside it.
- Everything stays in the same Firebase project (`tradepulseai-b7687`) and database.
- Only a new Hosting site is deployed. The TradePlusAI site and the Firestore rules are not touched.

### Requirements
- The **Blaze** (pay-as-you-go) plan on the project. Cloud Run needs it.
- The [gcloud CLI](https://cloud.google.com/sdk/docs/install).
- The Firebase CLI: `npm i -g firebase-tools`.

### Deploy
```bash
gcloud auth login
```
```bash
firebase login
```
```bash
./deploy.sh
```
- Right after the first deploy, open the link on your phone. The first visitor creates the
  **access code**: a public URL must never control trading. Then go to **Settings → Connections &
  security** and enter the **Groww API key** and **API secret**.
- Settings shows only whether the Groww keys are set and the key's last 4 characters, never the values.
- In the database, the Groww keys are encrypted (AES-256-GCM) with `SETTINGS_KEY`, which lives only on
  the server, and the access code is stored only as a hash (`settings/pdlBfMobileSecrets`).
- You can change the access code in Settings. "Lock" forgets it on that device.
- Re-run `./deploy.sh` to ship updates. It keeps the same `SETTINGS_KEY`.
- `SITE=my-site ./deploy.sh` uses another Hosting site id, if `tradeai-pdlbf` is taken.
  Also change `.firebaserc` to match.
- `ENGINE=off ./deploy.sh` deploys the server as a viewer (see below).
- Locally, `GROWW_API_KEY` / `GROWW_API_SECRET` / `APP_ACCESS_CODE` in `server/.env` still work.
  Groww keys saved in the app take precedence.

### Without Cloud Run
- `./deploy-hosting.sh` publishes only the mobile app to Firebase Hosting.
- Run the trading server anywhere else that stays on during market hours: a VM, Render, Railway, or
  your computer with a tunnel. For example, run `npm start`, then
  `npx cloudflared tunnel --url http://localhost:4000`.
- The first time you open the hosted app, it asks for the server's `https://` address and keeps it on
  the device. You can change it later in Settings → Engine → Server.
- Or bake the address in at build time: `VITE_API_URL=https://your-server ./deploy-hosting.sh`.
- The server accepts calls only from the Hosting origins. Add others with `ALLOWED_ORIGINS`.
- Anyone reaching the server from outside this machine must create or enter the access code first.

### Costs
- One always-on instance (1 vCPU, 512 MiB) costs roughly what a small VM does.

## Android app (the engine runs on the phone)
- The Android app runs the **same PDL-BF engine** as the server, on the phone, while the app is open.
  The engine code is shared from `server/src`, and `client/src/engine` wires it up for the phone.
- It needs no server and no Cloud Run. It uses the same Firestore database.
- Groww's API refuses calls from websites, so only the Android app can do this. The app calls Groww
  through Android's native HTTP. A web browser can't.
- **Install:** each push builds an APK on GitHub Actions (workflow "Android APK"). Download it from the
  `android-latest` release, or from the run's artifacts. Then open it on the phone and allow installs
  from that source. Every build is signed with the same key, so new versions install over the old one.
- **First run:** go to Settings → Connections and enter all three Groww values together:
  `GROWW_ACCESS_TOKEN`, `GROWW_API_KEY` and `GROWW_API_SECRET`. Each field has an eye button to show or hide
  the value (on the phone it also reveals the saved one), a **Scan** button and a **Paste** button.
  **Scan** reads the text itself: take a photo of the screen or paper showing the value, or pick a
  screenshot (the sharpest option). Text is read on the phone with Google ML Kit, offline. If the text
  shows all three values with their names (`GROWW_API_KEY: …` or `NAME=value` lines, or JSON), every
  field is filled at once. Check the result with the eye before saving: text recognition can confuse
  `O`/`0` and `l`/`1`. In a browser only Paste is offered. The app connects with the token. When the token expires, the
  key and secret renew it. Later, you can replace the daily token on its own. All three stay on that
  phone.
- **Auto-scan** scans every index every 5 seconds in market hours. It reuses cached Groww data and
  stays within Groww's rate limit, and it steps aside while the minute's entry pass runs.
- **Real-time scanner (no "Scan now").** While the app is open it is subscribed live: in a browser
  over a WebSocket to the server's `/api/live` (access code sent as the first message), on the phone
  straight from its own engine. Every index is scanned every 5 s by itself, and the scanner, signals,
  positions and P&L are pushed after every scan or position change. If the socket drops, the app
  reconnects by itself and polls every 10 s meanwhile.
- **Auto-enter** (formerly "Enable trading") places confirmed setups.
- **Notifications:** you get one when a setup is ready and one when a trade is placed.
- **Trading only runs while the app is open.** While trading is on, the screen stays on, because
  Android pauses apps in the background and exits would stop being managed.
- **One phone trades at a time.** That phone holds the lease in `settings/pdlBfEngineLease`. Other
  phones show the same data as viewers. One takes over about a minute after the trading phone closes
  the app, or right away with Settings → Engine phone → Take over.
- Don't run a server with `ENGINE=on` at the same time as the app, or the same setup can be placed twice.
- **Build locally** (needs Android Studio and Node 24):
  ```bash
  npm run android:sync
  ```
  Then open `client/android` in Android Studio.
