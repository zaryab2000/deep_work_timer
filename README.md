# Deep Cycle

Focus cycles, a site blocker and a work log that syncs to Notion.

## Install (2 minutes)
1. Unzip into a folder you will keep. Chrome loads the extension from that folder.
2. Open `chrome://extensions` (Brave: `brave://extensions`, Edge: `edge://extensions`).
3. Turn on **Developer mode**.
4. Click **Load unpacked** and select the `deep-cycle` folder.
5. Click the puzzle icon in the toolbar and pin **Deep Cycle**.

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

## Daily use
| Action | How |
|---|---|
| Open | Toolbar icon, or Alt+Shift+F |
| Start | Type the task, press Enter |
| Pause or resume | Button, or Alt+Shift+P |
| Block a site | **Sites** page, or the button in the popup while on that site |
| Log the result | Write one line when the cycle ends |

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

## Updating
Replace the files in the folder, then click the reload arrow on the extension card.
Your log stays. Removing the extension deletes the local log, so export a CSV first.
