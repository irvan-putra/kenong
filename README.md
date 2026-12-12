# kenong

A posting queue with an approval gate: a post goes out only after you approve it, and a slot you never approve turns into a reminder instead of a post.

Kenong is the gamelan instrument that keeps time and marks where each section begins, which is the job here.

## What it is

You draft a post: an image, a caption, an account and a slot in WIB. Kenong asks you once per post, in one message that carries the finished thing rather than a description of it:

- the image, as a file stored byte for byte under its content hash
- the caption exactly as it would go out, with its character count
- the account and the slot, both named, in WIB
- the first comment, when there is one
- what delivery that account gets, so a reminder-only account cannot look like an API post

You reply `approve`, `edit` with a new caption, or `skip`. Nothing else moves the post.

At the slot, an approved post is delivered. A post that was never approved posts nothing: the slot becomes a reminder with the same caption and image, the post is marked missed, and the approval is spent. If you approve late, you choose `now` or `next`, and the history keeps which one you chose.

Four states are visible in one queue: `drafted`, `awaiting_approval`, `approved`, then `posted` or `missed`. `late_choice` holds a post that was approved after its slot and is waiting for `now` or `next`. `skipped` is the end of a post you dropped.

Pre-approving a batch is the same approval applied to several posts at once, for when you will be away: `kenong approve-batch <id> <id> <id>`.

## What this version does not do

No platform adapters. Nothing is published through Instagram, Telegram, LinkedIn, YouTube or X yet: every post is delivered as a reminder package for you to post by hand. That is on purpose. The queue, the gate, the reminder and the history are the parts every adapter needs, and they are the parts worth getting right first. See the roadmap below.

Also not here yet: analytics, comment replies, per-platform image checks (size, aspect, format per account), more than one person, and any catch-up window for a slot that came due while the process was down.

## How it is built

Node 22, no runtime dependencies. The queue is one JSON file, written whole and atomically, so a crash leaves the previous version rather than half a write. Images are stored by content hash in `data/blobs/`, so the queue holds the exact bytes it will deliver and a re-used image is stored once. Every state change is appended to that post's own history with its time and reason.

Small files, one topic each:

| File                          | What it owns                                                              |
| ----------------------------- | ------------------------------------------------------------------------- |
| `src/config.js`               | reading and checking the config; accounts, slots, lead time, nudge delay  |
| `src/time.js`                 | Jakarta wall-clock time, WIB formatting, the next slot                    |
| `src/store.js`                | the JSON store, atomic writes, one change at a time                       |
| `src/blobs.js`                | storing an image by content hash; JPEG and PNG only for now               |
| `src/post.js`                 | turning a draft into a queued post; validation                            |
| `src/queue.js`                | the states a post may move through, and the history entry for each move   |
| `src/approval.js`             | the gate: sending the message, reading a reply, expiry, batch approval    |
| `src/render.js`               | the wording of every message, as plain text                               |
| `src/publish.js`              | the one place a post becomes delivered                                    |
| `src/publishers/`             | the reminder publisher; platform adapters go here later                   |
| `src/scheduler.js`            | the tick: what is due now, and the loop that runs it                      |
| `src/transports/`             | how a message reaches you: console, http, and the seam for a chat adapter |
| `src/server.js`               | the HTTP face: posts, replies, batch approval, blobs, health              |
| `src/cli.js`, `bin/kenong.js` | the command line                                                          |

The tick is idempotent: every step is keyed off a state that the step itself moves, so running it twice in the same minute sends one message, not two.

## Run it

```sh
cp kenong.example.json kenong.json      # accounts, slots, lead time
export KENONG_TOKEN="$(head -c 32 /dev/urandom | base64)"   # any long random string
node bin/kenong.js check                # config is read and checked, nothing runs
node bin/kenong.js draft --account buildclub.indo --caption-file caption.txt --image photo.jpg --at 2026-12-20T19:30
node bin/kenong.js queue
node bin/kenong.js reply <post-id> --text approve
node bin/kenong.js serve --port 8787    # the ticker plus the HTTP API
```

The HTTP API refuses to start without `KENONG_TOKEN` set. `--insecure` exists for a run on your own machine and nothing else. The token is the only credential Kenong holds, and it comes from the environment, never from the config file.

Config fields: `data_dir`, `slots` (times of day in WIB), `approval_lead_minutes` (how long before its slot a draft is put in front of you), `nudge_after_minutes` (the one nudge after a reminder), `transport` (`console` or `http`), `accounts` (`id`, `platform`, optional `note` and `max_caption`).

## Where the approval message lands

That is not decided in this repository, because it is not a code question. `docs/approval-channel.md` sets out the transport contract, what the two built-in transports do, and the realistic chat options with what each one costs. The core does not care which one wins: a chat adapter implements one send function and posts his reply back to one route.

## HTTP API

Every route except `/api/health` needs `authorization: Bearer $KENONG_TOKEN`.

| Route                        | What it does                                                                             |
| ---------------------------- | ---------------------------------------------------------------------------------------- |
| `GET /api/health`            | is it up, and how many posts sit in each state                                           |
| `GET /api/slots`             | the configured slots and the next one                                                    |
| `GET /api/posts`             | the queue, oldest slot first; `?state=` filters                                          |
| `GET /api/posts/<id>`        | one post with its events                                                                 |
| `POST /api/posts`            | draft a post: `account`, `caption`, `scheduled_at` (WIB), `image_path` or `image_base64` |
| `POST /api/posts/<id>/reply` | `{"text": "approve"}` or `{"action": "edit", "caption": "..."}`                          |
| `POST /api/approve-batch`    | `{"ids": ["post-...", "post-..."]}`                                                      |
| `POST /api/tick`             | run the tick now                                                                         |
| `GET /api/blobs/<name>`      | the stored image, for a chat adapter to attach                                           |

## Tests and checks

```sh
npm test          # node --test, no test framework to install
npm run coverage  # line coverage 97.8%, branch 92.8% at the first landing
npm run lint      # eslint, flat config, no preset packages
npm run format    # prettier --check
npm run check     # node --check over every source file
```

The tests that matter most are behavioural: an unapproved draft at its slot posts nothing and becomes a reminder; an approved one is delivered; a tick run twice sends one message; a batch approval skips the posts whose slot has already passed; a failed send leaves the draft alone so the next tick retries. `test/invariants.test.js` runs 40 seeded simulations of random timing and random replies and asserts that no post is ever published without an approval, plus a fuzz over reply text and a 300-post load tick.

## Roadmap

- A chat adapter for the approval channel (the decision is `docs/approval-channel.md`).
- Instagram publishing: Content Publishing, two calls per post, Standard Access for an account you own, a long-lived token.
- Telegram publishing: a bot in the channel or group, no review.
- LinkedIn member posting, and YouTube uploads once there is video in the queue.
- X stays a reminder. It charges per post and Kenong will not bill per post.
- A catch-up window for API posts that came due while the process was down, so a missed slot becomes a reminder rather than a silent hole.
- Per-platform image checks in the approval message: format, size and aspect, so a bad crop shows up before it goes out.
- A read-only web view of the queue, for reading on a phone without a chat round trip.
- Per-account posting windows, and more than one person approving.

The reasoning behind each design choice, with the platform facts and the date they were read, is on the review page: <https://vanipy.com/kaji/kenong/>.

## License

AGPL-3.0. See [LICENSE](LICENSE).

---

Built with AI assistance. Not everything by Irvan.
