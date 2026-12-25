# Vercel -> Postman / App audit (25 Dec 2026)

Prince rule: **website = landing only. App = PC/Mac/Linux/Android, no Vercel.**
Postman (Cloudflare Worker, free) = thin only: payment, plan, inbox store, heartbeat.
Agent/chat/tools/browser run in the app with the user's own key; chats/profile/plan in Firebase.

## Counts

- APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct): **78** routes
- SERVER-LATER (public/always-on endpoint; not postman, not Vercel): **33** routes
- APP-LOCAL timer / postman heartbeat only (no polling): **8** routes
- POSTMAN (done): **4** routes
- DEAD - remove (Whop only): **3** routes
- POSTMAN-LATER (push send; VAPID secrets in postman): **1** routes
- POSTMAN (inbox store done; reply in app): **1** routes

## Every server route

| Route | Where it lives now |
|---|---|
| `/api/account` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/agent` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/agent/step` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/agent/tick` | APP-LOCAL timer / postman heartbeat only (no polling) |
| `/api/artifacts` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/artifacts-public` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/artifacts-run` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/attachments` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/billing/activate` | DEAD - remove (Whop only) |
| `/api/billing/checkout` | POSTMAN (done) |
| `/api/billing/gumroad` | DEAD - remove (Whop only) |
| `/api/billing/paddle` | DEAD - remove (Whop only) |
| `/api/billing/portal` | POSTMAN (done) |
| `/api/billing/state` | POSTMAN (done) |
| `/api/billing/whop` | POSTMAN (done) |
| `/api/brain` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/brief` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/brief/tick` | APP-LOCAL timer / postman heartbeat only (no polling) |
| `/api/browser` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/buddy-avatar` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/business` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/channel-pay` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/channels/slack` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/channels/telegram` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/channels/twilio` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/channels/whatsapp` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/channels/whatsapp-cloud` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/chat` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/chat/stream` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/chatgpt` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/collab` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/composio` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/computer-setup` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/coworker` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/coworker-email` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/creds` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/device/plan` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/device/plan/run` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/device/run` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/device/status` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/devices` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/e2b/backup` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/e2b/create` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/e2b/delete` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/e2b/files` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/e2b/fs` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/e2b/pause` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/e2b/plan` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/e2b/screen` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/e2b/shell` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/e2b/tabs` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/e2b/view` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/e2b/warm` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/eval` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/fix` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/fount` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/fount/mine` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/identity` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/learn` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/link-wallet` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/link-wallet/callback` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/local` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/marketplace` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/mcp` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/mcp/connections` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/mcp/oauth/authorize` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/mcp/oauth/register` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/mcp/oauth/token` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/media` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/meetings` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/meetings/baas` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/meetings/bot` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/missions` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/missions/tick` | APP-LOCAL timer / postman heartbeat only (no polling) |
| `/api/models` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/native-auth/redeem` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/native-auth/start` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/onboarding` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/orgs` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/pc-tools` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/plan-engine` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/proactive/tick` | APP-LOCAL timer / postman heartbeat only (no polling) |
| `/api/profile` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/proof` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/repo` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/research` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/routines/hook` | APP-LOCAL timer / postman heartbeat only (no polling) |
| `/api/routines/manage` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/routines/run` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/routines/wake` | APP-LOCAL timer / postman heartbeat only (no polling) |
| `/api/rules` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/runner` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/runner/tick` | APP-LOCAL timer / postman heartbeat only (no polling) |
| `/api/runner/watch` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/shop/img` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/site-data` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/site-public` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/site-track` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/sites` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/skills/fetch` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/skills/install` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/status` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/team/run` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/terminal` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/tijori/complete` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/tijori/owner` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/tools` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/vault` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/vault/health` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/venus-dive/end` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/venus-dive/step` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/vmaps` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/vmaps/tiles/[z]/[x]/[y]` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/voice/calls` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/voice/realtime` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/voice/rt` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/voice/settings` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/voice/status` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/voice/test` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/voice/tts` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/voice/turn` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/voice/twiml` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/voice/web` | SERVER-LATER (public/always-on endpoint; not postman, not Vercel) |
| `/api/vpassword` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/watchers` | APP-LOCAL (runs in PC/Android app local server, user key / Firebase direct) |
| `/api/watchers/tick` | APP-LOCAL timer / postman heartbeat only (no polling) |
| `/api/web-push` | POSTMAN-LATER (push send; VAPID secrets in postman) |
| `/api/webhooks/resend` | POSTMAN (inbox store done; reply in app) |

## Vercel dependency removed in this change

- `@vercel/functions` waitUntil -> `lib/wait-until.ts` in-process (app stays alive in tray/background); package removed.
- Sites custom-domain Vercel API + `cname.vercel-dns.com` default -> Firestore record + DNS to landing host (Cloudflare); `CUSTOM_DOMAIN_CNAME/A` env when landing host final.
- `VERCEL_URL/VERCEL_ENV/VERCEL_GIT_COMMIT_SHA`, `x-vercel-ip-*`, `x-vercel-id` -> app env / `cf-ipcountry` / `x-venus-hops`.
- User Vercel deploy tool + API preset + brand entries removed (Prince 24 Dec rule).
- Privacy/setup/error copy: Vercel -> Cloudflare postman + Firebase / app environment.
- Billing checkout/state/portal: app -> postman (`NEXT_PUBLIC_POSTMAN_URL`) with Firebase ID token; local `/api` fallback only for old website build during move.
- Whop webhook: postman verifies Standard Webhooks signature (base64, whole `ws_` secret) — earlier draft hex signature was wrong and is replaced.

## Still honest gaps (not faked)

- SERVER-LATER routes above need a public always-on endpoint (channels, voice realtime, meetings bot, MCP OAuth, published sites/wildcard, wallet link). They do NOT run on postman and must not go back to Vercel; they wait for the agent machine / own server decision. App must show calm English "not set up yet" until then.
- Web-push send, trial-variant auto-create (postman reads persisted/env trial ids; if none, normal price honestly), wallet domain registration: postman-later.
- Gumroad/Paddle routes are dead code to delete in a cleanup commit (Whop only); they are not wired in the app checkout anymore.
- Word "vercel" may still appear as a recognised user word in risk/keyword lists — that is vocabulary, not a dependency.

