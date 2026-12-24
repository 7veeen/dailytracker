# DayTracker — Daily Laptop Usage App & Live Web Sync

DayTracker is a self-hosted daily laptop usage tracker made of **two parts that work together in real time**:

1. **Upload Page (`/upload` & in-app `Upload` tab)** — share both:
   - **Phone & Wellbeing** (sleep duration, bedtime/wake time, quality, unlocks, notifications, steps, active/focus minutes, mood, and phone apps from Digital Wellbeing — manual entry OR CSV/JSON export import).
   - **Laptop Usage** (apps/websites used, categories, durations — manual entry OR CSV/JSON upload).
2. **Phone App (`/` as an installable PWA or compiled Android `.apk`)** — displays **Sleep vs. Phone vs. Laptop** overview, 7-day trends, category charts, and updates **automatically** whenever the app and webpage are both online.

### Automated Online Sync (App ↔ Webpage)

Both the phone app and the webpage share an automatic sync engine (`public/sync.js`):
- **Instant push when online** — saving any entry immediately updates the server and broadcasts live over Server-Sent Events (`/api/events`) to all open devices.
- **Offline queue & auto-retry** — if either side goes offline, updates are saved locally in `dt_sync_queue` and **automatically uploaded** when the device reconnects (`online` event), returns to the foreground (`visibilitychange`), connects to SSE, or every 30 seconds while **Auto-Sync** is enabled.
- **Live presence indicator** — when both the phone app and webpage are open, the top bar shows `Live • 2 online`.

Everything runs on **zero external npm dependencies** using Node.js 22's built-in `http` server and `node:sqlite` database (`data/daytracker.db`).

---

## How Everything Connects

```text
┌───────────────────────────┐         POST /api/usage         ┌───────────────────────────┐
│   Laptop Browser          │ ──────────────────────────────► │   Node.js + SQLite Server │
│   http://localhost:3000/  │         (Manual or CSV/JSON)    │   (server.js + db.js)     │
│   upload                  │                                 │   data/daytracker.db      │
└───────────────────────────┘                                 └─────────────┬─────────────┘
                                                                            │
                                                              Live SSE push │ GET /api/usage
                                                              (/api/events) │
                                                                            ▼
                                                              ┌───────────────────────────┐
                                                              │   Phone App               │
                                                              │   • Android .apk (native) │
                                                              │   • OR Installable PWA    │
                                                              │   (works offline cached!) │
                                                              └───────────────────────────┘
```

---

## Project Structure

```text
daytracker/
├── server.js                      # Zero-dependency Node.js server (API, SSE live sync, static files, APK download)
├── db.js                          # SQLite database layer using Node 22 built-in node:sqlite
├── package.json                   # Run & Capacitor scripts
├── capacitor.config.json          # Android APK packaging config (supports local HTTP Wi-Fi sync)
├── .github/workflows/build-apk.yml# Free cloud build that compiles daytracker.apk on GitHub Actions
├── data/                          # Auto-created SQLite database (daytracker.db)
├── downloads/                     # Place daytracker.apk here to enable direct download at /download
├── sample-data/
│   ├── sample-usage.csv           # Example multi-day CSV template
│   └── sample-usage.json          # Example multi-day JSON template
└── public/
    ├── index.html                 # Phone-first Dashboard + History + Upload + Settings
    ├── upload.html                # Dedicated laptop daily usage entry / file upload page
    ├── download.html              # APK download & PWA installation hub
    ├── styles.css                 # Responsive dark/light theme UI
    ├── app.js                     # Charts (SVG), live SSE sync, offline cache, settings
    ├── upload.js                  # Manual entry editor + CSV/JSON parser & uploader
    ├── manifest.json              # Web App Manifest for installable PWA
    ├── sw.js                      # Service Worker for offline shell caching
    └── icons/                     # App icons (SVG + PNG)
```

---

## Prerequisites

- **Node.js 22.5 or newer** (check with `node -v`).
  - No `npm install` is required to run the server or webpage!
- Laptop and phone connected to the **same Wi-Fi network** (for local mode), **OR** a free cloud host (for access from anywhere — see [Step 5](#step-5-access-from-anywhere-cloud-deployment)).

---

## Step 1 — Start the Server on Your Laptop

1. Open a terminal inside the `daytracker` folder.
2. Start the server:

   ```bash
   npm start
   ```

   *(Or `node server.js`)*

3. You will see output similar to:

   ```text
   ======================================================
     DayTracker Server is running!
   ======================================================
     Database : C:\...\daytracker\data\daytracker.db
     Auth     : Open (set SYNC_TOKEN env var to protect)
     APK file : Not placed yet (PWA ready!)

     Laptop / Local:
       Dashboard : http://localhost:3000
       Upload    : http://localhost:3000/upload
       Download  : http://localhost:3000/download

     Phone on the SAME Wi-Fi:
       http://192.168.1.42:3000   (Wi-Fi)
   ======================================================
   ```

4. **Windows Firewall note (first time only):** If your phone cannot open `http://192.168.1.42:3000`, allow Node.js (or TCP port `3000`) through Windows Defender Firewall on **Private** networks:

   ```powershell
   # Run PowerShell as Administrator
   New-NetFirewallRule -DisplayName "DayTracker Server" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow -Profile Private
   ```

---

## Step 2 — Share Daily Laptop Usage from the Webpage

On your laptop browser, open:

- **`http://localhost:3000/upload`**

You have two ways to submit your daily usage:

### Option A — Manual Entry
1. Confirm the **Usage Date** (defaults to today).
2. Add each app/website with its **Category**, **Hours/Minutes**, and optional note.
   - Tip: Click **Copy Latest Day** to pre-fill yesterday's apps and just update the durations.
3. Add a short **Daily Summary Note** if you like.
4. Click **Sync to Server & Phone**.
   - Choose **Replace existing day** to overwrite, or **Merge / add to existing day** to combine entries.

### Option B — Upload CSV or JSON File
1. Switch to the **Upload CSV / JSON** tab.
2. Drag and drop your file (or click to browse).
3. Download ready-made templates directly from the page (or inspect `sample-data/sample-usage.csv` and `sample-data/sample-usage.json`).
4. Review the parsed preview table and click **Upload & Sync to Phone**.

The moment you submit, any open phone app updates **live without needing a manual refresh**!

---

## Step 3 — Run the App on Your Phone (Instant PWA — Ready Right Now)

You can install DayTracker on your phone **immediately** with zero builds:

1. Connect your phone to the same Wi-Fi as your laptop.
2. Open Chrome (Android) or Safari (iPhone) and visit the **Wi-Fi URL** printed in Step 1 (e.g. `http://192.168.1.42:3000`).
3. Tap the **Install App** banner (or open the browser menu `⋮` → **Add to Home screen** / **Install app**).
4. Launch **DayTracker** from your phone's home screen — it opens fullscreen with its own app icon, caches your latest data for offline viewing, and syncs live whenever the server is reachable.

> **Note about iOS `.app` / `.ipa`:** Apple does not allow direct sideloading of unsigned `.app`/`.ipa` files without a Mac and Xcode signing. Installing as a **PWA** works natively on both Android and iPhone with no Mac required.

---

## Step 4 — Build & Download the Android `.apk` File

Because Java / Android Studio is not required on the server itself, you have **two ways** to generate a real, directly downloadable `daytracker.apk`:

### Method A (Recommended — No Android Studio Needed!): GitHub Actions Cloud Build

This project includes `.github/workflows/build-apk.yml`, which compiles the Android `.apk` automatically on GitHub's free servers.

1. Create a new repository on GitHub.
2. Push this `daytracker` folder to the repository:

   ```bash
   git init
   git add .
   git commit -m "Initial DayTracker app"
   git branch -M main
   git remote add origin https://github.com/<your-username>/<your-repo>.git
   git push -u origin main
   ```

3. On GitHub, open the **Actions** tab → select **Build Android APK** → click the latest run (or click **Run workflow**).
4. When it finishes (~2–3 minutes), download the **`daytracker-apk`** artifact zip and unzip it to get **`daytracker.apk`**.
5. Copy **`daytracker.apk`** to:
   - Either directly onto your Android phone to install (allow *"Install unknown apps"* when prompted), **OR**
   - Into `daytracker/downloads/daytracker.apk` on your laptop — your server will automatically show a **Download `daytracker.apk`** button at `http://<your-wifi-ip>:3000/download`!

### Method B — Build Locally on Windows (Capacitor + Android Studio)

If you have (or install) **Android Studio** with JDK 17/21 and Android SDK:

```bash
# 1. Install Capacitor packages
npm run cap:init

# 2. Generate the native Android project
npm run cap:add

# 3. Allow plain HTTP (needed for local Wi-Fi http://192.168.x.x:3000 sync)
#    Open android/app/src/main/AndroidManifest.xml and add:
#      android:usesCleartextTraffic="true"
#    inside the <application ...> tag.

# 4. Copy web files into Android project
npm run cap:sync

# 5. Open in Android Studio and build APK
npm run cap:open
#    In Android Studio: Build -> Build Bundle(s) / APK(s) -> Build APK(s)
```

Or build from command line inside `android/`:

```bash
cd android
.\gradlew.bat assembleDebug
# Output: android\app\build\outputs\apk\debug\app-debug.apk
```

Copy `app-debug.apk` to `downloads/daytracker.apk` so your server serves it directly at `/download`.

### First-Time Setup Inside the Installed `.apk`
1. Open the **DayTracker** app on your Android phone.
2. Tap the **Settings** tab.
3. Enter your **Server URL**:
   - On local Wi-Fi: `http://192.168.1.42:3000` (use the exact IP shown by `npm start`).
   - On the cloud: `https://your-daytracker-url.onrender.com` (no trailing slash).
4. Tap **Test Connection**, then **Save & Reconnect**.
5. If your server uses a `SYNC_TOKEN`, enter it in the **Sync Token** field as well.

> Whenever you edit files inside `public/` and rebuild your `.apk`, remember to run `npm run cap:sync` before rebuilding.

---

## Step 5 — Access from Anywhere (Cloud Deployment)

Local Wi-Fi mode works when your laptop and phone are on the same network. If you want your phone app to stay updated even on **mobile data / outside home**, deploy the server to any Node.js 22 host (Render, Railway, Fly.io, VPS, etc.):

1. **Push the repo to GitHub** (same step as Method A above).
2. **Create a Web Service** on your host (e.g., [Render](https://render.com) or [Railway](https://railway.app)):
   - **Runtime:** Node (22+)
   - **Build command:** *(leave empty — zero dependencies!)*
   - **Start command:** `npm start`
   - **Environment variables:**
     - `SYNC_TOKEN` = a private password (protects `POST` / `DELETE` so only you can upload or delete data)
     - `DATA_DIR` = path to a persistent disk/volume if your host uses ephemeral storage (e.g., `/data`)
3. Once deployed, you get a public HTTPS URL like `https://my-daytracker.onrender.com`:
   - **Laptop:** open `https://my-daytracker.onrender.com/upload` once a day.
   - **Phone (PWA):** open `https://my-daytracker.onrender.com` and install to home screen.
   - **Phone (APK):** open **Settings**, paste `https://my-daytracker.onrender.com` and your `SYNC_TOKEN`.

---

## Protecting Uploads with a Sync Token (Optional)

When running on a shared network or the internet, start the server with a `SYNC_TOKEN`:

```powershell
# PowerShell
$env:SYNC_TOKEN = "choose-a-strong-passcode"
npm start
```

```bash
# macOS / Linux / Git Bash
SYNC_TOKEN="choose-a-strong-passcode" npm start
```

Enter that same token once in the app's **Settings** tab (it is saved locally in your browser/app and sent on uploads and deletes).

---

## CSV & JSON Format Reference

### CSV Columns
`date,app_name,category,minutes,note,daily_notes`

- `date`: `YYYY-MM-DD` (if omitted, uses the date selected on the Upload page)
- `app_name` (or `app`, `name`): App or website name
- `category`: `Work`, `Study`, `Browser`, `Communication`, `Media`, `Gaming`, or `Other` (auto-mapped for common names)
- `minutes` (or `hours`): Integer minutes, or strings like `1h 30m` / `01:30`
- `note` *(optional)*: Short note for that app
- `daily_notes` *(optional)*: Overall summary note for that day

```csv
date,app_name,category,minutes,note,daily_notes
2026-12-24,VS Code,Work,180,Built API endpoints,Productive day
2026-12-24,Chrome,Browser,60,Docs & testing,Productive day
```

### JSON Format
See `sample-data/sample-usage.json`. Single-day `{ date, notes, entries: [...] }`, multi-day `{ days: [...] }`, and flat row arrays `[...]` are all supported.

---

## REST API Reference

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/health` | Server status, laptop/wellbeing day counts, live connected devices, APK availability |
| `GET` | `/api/events` | Server-Sent Events (SSE) stream pushing `usage-updated`, `wellbeing-updated`, and `presence` |
| `POST` | `/api/sync` | Atomic batch sync endpoint that flushes offline-queued laptop + wellbeing updates |
| `GET` | `/api/wellbeing` | List daily phone wellbeing & sleep logs (`?from=...&to=...&limit=180`) |
| `GET` | `/api/wellbeing/:date` | Single day's sleep, activity & phone app breakdown |
| `POST` | `/api/wellbeing` | Create/merge/replace a wellbeing day *(also ideal for MacroDroid / Tasker webhooks!)* |
| `POST` | `/api/wellbeing/bulk` | Upload multiple wellbeing days from CSV/JSON |
| `DELETE` | `/api/wellbeing/:date` | Delete a wellbeing day |
| `GET` | `/api/wellbeing/stats?days=7` | 7-day sleep/phone/steps trend & averages |
| `GET` | `/api/usage` | List daily laptop logs (`?from=YYYY-MM-DD&to=YYYY-MM-DD&limit=180`) |
| `GET` | `/api/usage/:date` | Full daily laptop log and app entries for one date |
| `POST` | `/api/usage` | Create/replace/merge one day's laptop usage *(protected if `SYNC_TOKEN` set)* |
| `POST` | `/api/usage/bulk` | Upload multiple laptop days at once *(protected if `SYNC_TOKEN` set)* |
| `DELETE` | `/api/usage/:date` | Delete a laptop day's log *(protected if `SYNC_TOKEN` set)* |
| `GET` | `/api/stats?days=7` | Laptop trend, streak, category totals, and top apps |
| `GET` | `/api/export?format=csv\|json&scope=all\|laptop\|wellbeing` | Download backup |
| `POST` | `/api/sample-seed` | Load 5 days of sample laptop + wellbeing data *(protected if `SYNC_TOKEN` set)* |
| `GET` | `/api/download-info` | Metadata for `downloads/daytracker.apk` and LAN Wi-Fi URLs |
| `GET` | `/download/daytracker.apk` | Direct APK download when present in `downloads/` |

---

## Automatic Android Digital Wellbeing & Sleep Capture

> **Important Android privacy limit:** Web browsers and PWAs are **not allowed** to silently read Android Digital Wellbeing or Sleep data directly. You have three easy options:

### Option 1 — Wellbeing File Import / Quick Entry (Works Now Everywhere)
Use the **Upload → Phone & Wellbeing** tab on either the webpage or phone app (templates: `sample-data/sample-wellbeing.csv` and `sample-data/sample-wellbeing.json`). Offline entries auto-sync the moment both sides are online.

### Option 2 — Automated Webhook (MacroDroid / Tasker — No Rebuild Needed)
Schedule a daily HTTP POST once a day from your Android phone to `http://<your-server>/api/wellbeing`:

```json
{
  "date": "2026-12-24",
  "mode": "merge",
  "source": "webhook",
  "sleepMinutes": 450,
  "phoneMinutes": 185,
  "unlocks": 44,
  "steps": 7500
}
```
Include header `Authorization: Bearer <SYNC_TOKEN>` if `SYNC_TOKEN` is enabled on the server.

### Option 3 — Native Android Plugin in the `.apk` (`UsageStatsManager`)
This repo includes [`android-plugin/WellbeingSyncPlugin.java`](android-plugin/WellbeingSyncPlugin.java), which reads today's Android Digital Wellbeing app screen time directly via `UsageStatsManager` (zero extra Gradle dependencies). When building the `.apk` locally with Android Studio:

1. Copy `android-plugin/WellbeingSyncPlugin.java` into:
   `android/app/src/main/java/com/daytracker/app/WellbeingSyncPlugin.java`
2. Add the permission inside `android/app/src/main/AndroidManifest.xml` (above `<application>`):
   ```xml
   <uses-permission android:name="android.permission.PACKAGE_USAGE_STATS" tools:ignore="ProtectedPermissions" />
   ```
   *(Ensure `xmlns:tools="http://schemas.android.com/tools"` is on `<manifest>`.)*
3. Register the plugin inside `MainActivity.java`:
   ```java
   @Override
   public void onCreate(Bundle savedInstanceState) {
       registerPlugin(WellbeingSyncPlugin.class);
       super.onCreate(savedInstanceState);
   }
   ```
4. Rebuild the `.apk` and install it. Open **Settings → Grant Usage Access** once — from then on, DayTracker automatically reads today's phone app usage and syncs it whenever the app and webpage are online!

*(For automatic **sleep** and **step** reading inside a native APK, Android requires integrating **Google Health Connect** and requesting `READ_SLEEP` / `READ_STEPS` permissions.)*

---

## Running Both Server & App Together — Daily Workflow

1. Make sure `npm start` is running on your laptop (or hosted in the cloud).
2. At the end of the day, open **`/upload`** on your laptop and submit your usage (manually or via CSV/JSON).
3. Open **DayTracker** on your phone — it updates automatically in real time and caches the data for offline viewing!

---

## Troubleshooting

- **Phone cannot reach `http://192.168.x.x:3000`:**
  - Confirm laptop and phone are on the **same Wi-Fi** (not guest Wi-Fi / mobile data).
  - Verify the Windows Firewall rule for port `3000` is added.
  - Double-check the IP address printed by `npm start` (it can change after reconnecting to Wi-Fi).
- **Android APK says "Could not connect":**
  - Ensure `Server URL` in **Settings** starts with `http://` (for local Wi-Fi) or `https://` (for cloud) with no trailing slash.
  - If you built the APK manually, confirm `android:usesCleartextTraffic="true"` is set in `AndroidManifest.xml` (GitHub Actions sets this automatically).
- **Port 3000 already in use:**
  - Run on another port:
    ```powershell
    $env:PORT = 4000; npm start
    ```
- **Node version error (`node:sqlite` not found):**
  - Upgrade to **Node.js 22.5+** from [nodejs.org](https://nodejs.org/).
