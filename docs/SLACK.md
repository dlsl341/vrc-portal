# Slack messages – setup

The portal can send members their portal messages as **Slack direct messages** instead of (or as well as) email:
bookings from the waitlist, class cancellations, fees, regatta shifts and reminders, damage reports and join
requests for admins, and so on. Everything is built. It only needs the club's Slack app and its token.

Until the token is added, nothing changes: everyone keeps getting email, and members don't see the Slack choice.

## What a Slack workspace admin does (about 10 minutes)

1. Go to <https://api.slack.com/apps> → **Create New App** → **From a manifest** → pick the club workspace.
2. Paste the manifest below (YAML) → **Next** → **Create**.
3. **Install to Workspace** → **Allow**.
4. Open **OAuth & Permissions** and copy the **Bot User OAuth Token**. It starts with `xoxb-`.
   Treat it like a password: don't email it or paste it in chat.
5. Optional: under **Basic Information → Display Information**, add the VRC logo as the app icon.

```yaml
display_information:
  name: VRC Rowers Portal
  description: Messages from the Vancouver Rowing Club member portal
  background_color: "#231f20"
features:
  app_home:
    home_tab_enabled: false
    messages_tab_enabled: true
    messages_tab_read_only_enabled: true
  bot_user:
    display_name: VRC Portal
    always_online: false
oauth_config:
  scopes:
    bot:
      - chat:write
      - im:write
      - users:read
      - users:read.email
settings:
  org_deploy_enabled: false
  socket_mode_enabled: false
  token_rotation_enabled: false
```

## Adding the token to the portal (repo owner)

1. GitHub → the `vrc-portal` repo → **Settings → Secrets and variables → Actions → New repository secret**.
2. Name: `SLACK_BOT_TOKEN`. Value: the `xoxb-…` token. **Add secret**.
3. Redeploy: GitHub → **Actions** → the latest "Deploy" run on `main` → **Re-run all jobs** (or merge any change).
4. In the portal, go to **Admin page → Slack messages → Check connection**. It should say **Connected**.

## How it works

- Each member chooses on **My profile → How the portal reaches you**: ✉ Email (default), 💬 Slack, or Both.
- The portal finds them in Slack by the **email they use for the portal**, so it must be the same address as
  their Slack account. If it can't find them, their profile says so, and they keep getting email.
- Messages with a calendar invite or an attachment (shift invites, the weekly fee report CSV) always go
  by email too, because Slack can't add them to a calendar.
- If a Slack message fails, that person gets the email instead.
- Code: `functions/slack.js` (routing and Slack API, tests in `tests/slack.test.mjs`); `sendOnce` in `functions/index.js`.
- To switch Slack off, delete the `SLACK_BOT_TOKEN` secret and redeploy.
