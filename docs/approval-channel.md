# Where the approval message lands

**Decided: the approval page inside Kenong.** Irvan picked it on 12 Dec 2026 from the four options below, so the page is the channel and there is no chat adapter to build. The reasoning is kept here because the other options are still one adapter away if the page turns out to be the wrong shape.

## What the page is

One HTML document at `/approve/<KENONG_PAGE_KEY>/`, built from the queue at request time, with no external assets and no login. Everything waiting for him, in the order its slot comes due, with the image at its own pixel size and the dimensions written under it, the caption, the account, the slot and the answers that fit the state: approve, edit the caption, skip, and publish now or next when a slot was missed.

The answers go through the same gate as any other reply, so the page cannot publish something the queue would not.

## What protects it

- The key in the path is the only thing between a stranger and the page: anyone who has the link can read the queue and answer it. It is at least 24 characters, it lives in the environment rather than the config, and it can be rotated by changing `KENONG_PAGE_KEY` and restarting. The link itself comes from `GET /api/due`, which needs the API token.
- `cache-control: no-store`, `referrer-policy: no-referrer` and `x-robots-tag: noindex, nofollow`, so the page is not cached, indexed, or able to leak its key through a link he follows from it.
- A wrong or missing key answers `404` rather than `401`, so the route is not confirmed to anyone guessing at it.
- The API token is separate and never written into the page. The page cannot call the API, and the API cannot open the page.
- The server listens on 127.0.0.1 and is meant to sit behind the reverse proxy on his own server, so the page is reached over HTTPS at the address he already keeps.

## The nudge is not Kenong's job

`GET /api/due` answers one question and changes nothing: what needs him now, and when the next slot is due. It reads the queue in memory and returns the page link, so whatever does the nudging can send it without knowing anything else about Kenong. Nothing inside Kenong sends a notification.

## The options that were not picked

**A. The Instinct chat.** No new app, approvals where he already approves. It needs a bridge on the Instinct side that reads Kenong's outbox and posts his reply back, the same shape as the naung visitor watch: a scheduled check rather than a live socket, so it inherits that cadence and depends on Instinct being up when a slot comes due.

**B. A Telegram bot DM.** Self-contained, free, no app review, instant. One bot token in the environment, and one more app to check.

**D. Email reply.** Works from any device with no new app, and it is the slowest loop: SMTP and IMAP credentials on the server, and an approval that arrives after the slot is exactly the case the gate refuses.

Each of A, B and D is still one adapter: a transport implements `send(message) -> { messageId }`, and the answer comes back to `POST /api/posts/<id>/reply`. Nothing in the queue, the wording or the history depends on which channel is configured, so changing the answer later does not touch the gate.
