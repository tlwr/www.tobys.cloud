# pom.tobys.cloud

Simple pomodoro timer on a Cloudflare Worker. Styles come from
[assets.tobys.cloud](https://assets.tobys.cloud).

The countdown page schedules one timeout for the deadline. A repeating
interval is clamped once the tab is in the background, so the notification
would never run. The visible clock stops while the tab is hidden and
resumes from that same deadline.

## Develop

```bash
npm ci
npm run dev
```

## Deploy

```bash
npm run deploy
```
