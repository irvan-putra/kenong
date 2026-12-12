# Where the approval message lands

The queue has to ask a question and take an answer back. Everything else in Kenong is settled; this one is open, because the answer is about which chat you already read, not about code.

## What a transport has to do

A transport is two things:

1. **Out.** `send(message) -> { messageId }`. It delivers one message and reports the id it was given. The message is plain text plus the post id, the caption, the reply hint and the image (its hash, type, size, and a `blob_url` on this server to fetch the bytes).
2. **In.** Kenong's reply route takes his answer: `POST /api/posts/<post-id>/reply` with `{"text": "approve"}`, `edit <new caption>`, `skip`, `now`, `next` or `done`. Whatever carries the message to him has to carry his answer back to that route, with the bearer token.

Nothing else is required. The queue, the gate, the expiry, the batch approval and the history are all behind that seam, so a new chat channel is an adapter, not a rewrite.

Two transports ship in this version:

- `console` prints each message to stdout and numbers it. That is how the whole queue is driven in development and in the tests.
- `http` POSTs the message as JSON to `transport.url`, with the token in `authorization`. It is the generic adapter: point it at a small service that forwards to whatever chat, and have that service post the answer back.

A transport that fails loudly is correct: if `send` throws, the post keeps its state and the next tick tries again, rather than marking something approved that nobody saw.

## The realistic options

**A. The Instinct chat you already use.** No new app to open, and approvals land where you already approve things. It needs a bridge on the Instinct side that reads Kenong's outbox and posts your reply back, which is the same shape as the naung visitor watch: a scheduled check, not a live socket. So it inherits that cadence, minutes to hours, and depends on Instinct being up when a slot comes due. Cost: the most new machinery, and the gate lives partly outside the queue.

**B. A Telegram bot DM.** Self-contained on the server, free, no app review, and instant: one HTTP call out, and the bot's own updates for replies. It needs a bot token kept in the environment, and it is one more app for you to check. Cost: the lowest, and it does not depend on anything else being awake.

**C. Kenong's own approval page.** No third party at all: the server renders the queue, the image, the caption and four buttons, and you approve on the page. It shows the image at the size it will publish, which no chat client does reliably. But nothing pushes it to you: you have to open the URL, and the reminder that a slot is waiting has to come from somewhere else. Cost: least machinery, weakest nudge.

**D. Email reply.** Works from any device with no new app, but it is the slowest loop, it needs SMTP and IMAP credentials on the server, and an approval that arrives after the slot is exactly the case the gate is strict about. Cost: two more credentials and the slowest answer.

## What this version assumes

The `http` transport is the shape all four options fit: A, B and D each become a small adapter that turns one message into a chat or mail message and turns the answer back into a `POST`. C is a page on this server that calls the same reply route.

The core is built so the choice stays a plug-in: no message wording, no state and no history depends on which transport is configured. Changing the answer later means changing one config value and writing one adapter.
