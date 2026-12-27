# Deep Cycle

Focus cycles, a site blocker and a work log that syncs to Notion.

## Install (2 minutes)
1. Get `deep-cycle.zip` (or clone this repo) and keep the `deep-cycle` folder somewhere permanent.
2. Open `chrome://extensions` (Brave: `brave://extensions`, Edge: `edge://extensions`).
3. Turn on **Developer mode**.
4. Click **Load unpacked** and select the `deep-cycle` folder.
5. Click the puzzle icon in the toolbar and pin **Deep Cycle**.

## Update to a new version
1. Unzip over the **same folder** you loaded before, replacing its files.
2. Click the reload arrow on the Deep Cycle card in `chrome://extensions`.

Your log, block list and Notion connection stay. Loading from a different folder starts
empty, and removing the extension deletes the local log, so do neither when updating.

## Connect Notion (5 minutes, optional to start)
1. Open https://www.notion.so/developers/connections and create an internal connection.
   Turn on read, insert and update content.
2. Create a database with these properties, then choose ••• > Connections and add your connection.

| Property | Type |
|---|---|
| Task | Title |
| Date | Date |
| Tag | Select |
| Outcome | Select |
| Got done | Text |
| Focus minutes, Planned minutes, Pauses, Blocked attempts | Number |
| Full cycle, Flow | Checkbox |
| Session ID | Text |

3. In the extension, open Settings, paste the token and the database link, then click **Connect Notion**.

Cycles logged before you connect are sent once you do.

## Link Deep Work Tasks (optional)
1. Run [Deep Work Tasks](https://github.com/zaryab2000/deep_work_tasks).
2. In Deep Cycle **Settings**, check the app address (default `http://localhost:8787`) and save.
3. Reload the app tab.

| Action | How |
|---|---|
| Focus on a task | The timer button on a task in the app, or pick a task in the popup |
| Tick it off | "Finished the whole task" in the note after a cycle |
| Save a page | Right-click the page, a link or selected text, then **Add to Deep Work Inbox** |

## Daily use
| Action | How |
|---|---|
| Open | Toolbar icon, or Alt+Shift+F |
| Start | Type the task, choose focus, break and number of cycles, press Enter |
| Next task | Change "Working on next" during any break |
| Pause or resume | Button, or Alt+Shift+P |
| Block a site | **Sites** page, or the button in the popup while on that site |
| Log the result | Write one line when the cycle ends |

## Sessions of several cycles
- Choose 1 to 12 cycles. Each next cycle starts by itself when its break ends.
- **Skip to break** ends the current cycle early and continues the session.
- **End session** logs the current cycle and stops.
- If your screen is locked, or there is no keyboard or mouse activity for the first
  5 minutes of a self-started cycle, it waits at full length until you press Resume.
- A session left for more than 2 hours after a break is closed.

## Rules it follows
- Pausing and breaks unblock sites. "Keep sites blocked while paused" changes that.
- Flow = a full cycle with no pauses and no blocked visits.
- Cycles under 1 minute are not logged.
- The cycle pauses itself if your screen locks or the computer sleeps.
- A cycle reaches Notion after you save or skip its note, or when the break ends.
- Deleting a row here does not delete it in Notion.

## Limits
- Blocks websites in this browser only, not desktop apps or your phone.
- Incognito is not covered unless you turn on "Allow in Incognito" for the extension.
- You can switch it off from `chrome://extensions`.

## Privacy and permissions
- Access to all sites is needed to redirect blocked pages.
- The only content script runs on the Deep Work Tasks address you set. It passes task names,
  focus times and saved pages between the app and the extension, and nothing else. It cannot
  change settings or reach the Notion token.
- The only server the extension can connect to is `api.notion.com` (enforced by its content security policy).
- The Notion token is stored unencrypted in your browser profile. It is never in this repo.

## Development
```
npm install
npx playwright install chromium
npm test            # browser tests, Notion is faked
npm run package     # builds dist/deep-cycle.zip from the last commit
```
