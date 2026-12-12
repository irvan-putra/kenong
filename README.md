# kenong

A posting queue with an approval gate: a post goes out only after you approve it, and a slot you never approve turns into a reminder instead of a post.

Kenong is the gamelan instrument that keeps time and marks where each section begins, which is the job here.

## What it is

You draft a post: an image, a caption, an account and a slot in WIB. Kenong puts it in front of you once, on the approval page, with the finished thing rather than a description of it:

- the image, at its own pixel size, so a bad crop shows up here rather than on the feed
- the caption exactly as it would go out, with its character count
- the account and the slot, both named, in WIB
- the first comment, when there is one
- what delivery that account gets, so a reminder-only account cannot look like an API post

You answer approve, edit the caption, or skip. Nothing else moves the post.

At the slot, an approved post is delivered. A post that was never approved posts nothing: the slot becomes a reminder with the same caption and image, the post is marked missed, and the approval is spent. If you approve late, you choose now or next, and the history keeps which one you chose.

Four states are visible in one queue: `drafted`, `awaiting_approval`, `approved`, then `posted` or `missed`. `late_choice` holds a post that was approved after its slot and is waiting for now or next. `skipped` is the end of a post you dropped.

Pre-approving a batch is the same approval applied to several posts at once, for when you will be away: `kenong approve-batch <id> <id> <id>`.

## What this version does not do

No platform adapters. Nothing is published through Instagram, Telegram, LinkedIn, YouTube or X yet: every post is delivered as a reminder package for you to post by hand. That is on purpose. The queue, the gate, the reminder and the history are the parts every adapter needs, and they are the parts worth getting right first. See the roadmap below.

Kenong does not send notifications. The approval page is where the queue lives and a read-only endpoint says what is due; the nudge that reaches you is somebody else's job, deliberately.

Also not here yet: analytics, comment replies, per-platform image checks (size, aspect, format per account), more than one person, and any catch-up window for a slot that came due while the process was down.

## The approval page

The page is the approval channel. It is one HTML document built from the queue at request time, with no external assets and no login.

What it shows: everything waiting for you, in the order its slot comes due. Each card carries the image at its own pixel size with the dimensions written under it, the caption, the account, the slot and the answers that fit its state:

| State on the card                 | What you can do                            |
| --------------------------------- | ------------------------------------------ |
| waiting for approval              | Approve · edit the caption and save · Skip |
| missed its slot, or approved late | Publish now · Next slot · Skip             |
| post it by hand                   | Mark posted · Skip                         |

Below that: what is approved for a future slot, and the last few posts that went out or were dropped.

### How it is reached

The page lives at `/approve/<KENONG_PAGE_KEY>/`. The key is a long random string in the environment, at least 24 characters, never in the config file and never in a log. The server prints the path with the key masked; the full link is in `GET /api/due` as `page_path`, and as `page_url` when `public_url` is set in the config, which is what a nudge should send him.

The server listens on 127.0.0.1 and is meant to sit behind the reverse proxy on his own server, so the page is reached over HTTPS at the address he already keeps. `public_url` is that address.

### What protects it

- The key in the path is the only thing standing between a stranger and the page: anyone who has the link can read the queue and answer it. It is a capability, like a shared secret, so it is long, it is rotatable (change `KENONG_PAGE_KEY` and restart), and it should not be pasted anywhere public.
- The page sends `cache-control: no-store`, `referrer-policy: no-referrer` and `x-robots-tag: noindex, nofollow`, so it is not kept in a shared cache, not indexed, and does not leak the key to any link he follows from it.
- Its own actions post to the same key path, and they go through the same gate as any other answer, so nothing on the page can publish something the queue would not.
- The API token (`KENONG_TOKEN`) is separate and is never written into the page. The page cannot call the API, and the API cannot open the page.
- A wrong or missing key answers `404`, not `401`, so the route is not confirmed to anyone guessing.
- The page shows nothing but the queue: no settings, no accounts, no tokens.

If the key is lost, the page is unreachable until it is rotated; nothing is lost, because the queue is in the data file, not in the page.

### The read-only endpoint

`GET /api/due` answers one question and changes nothing: what needs him now, and when the next slot is due. It needs the bearer token, it reads the queue in memory, and it returns the same view the page shows in JSON:

```json
{
  "count": 1,
  "nothing_due": false,
  "next_slot_wib": "Sat 12 Dec 2026, 19:30 WIB",
  "needs_attention": [
    {
      "post_id": "post-...",
      "kind": "approval_waiting",
      "account": "buildclub.indo",
      "slot_wib": "Sat 12 Dec 2026, 19:30 WIB",
      "waiting_since": "2026-12-12T04:00:00.000Z",
      "minutes_until_slot": 330,
      "overdue": false
    }
  ],
  "page_path": "/approve/<key>/"
}
```

`kind` is one of `approval_waiting`, `late_choice_waiting`, `missed_waiting` or `post_by_hand`, so whoever reads it can decide what the nudge should say without guessing. `overdue` is true when the slot has already passed, which for `missed_waiting` and `post_by_hand` is the normal case.

## How it is built

Node 22, no runtime dependencies. The queue is one JSON file, written whole and atomically, so a crash leaves the previous version rather than half a write. Images are stored by content hash in `data/blobs/`, so the queue holds the exact bytes it will deliver and a re-used image is stored once. Every state change is appended to that post's own history with its time and reason.

Small files, one topic each:

| File                          | What it owns                                                             |
| ----------------------------- | ------------------------------------------------------------------------ |
| `src/config.js`               | reading and checking the config; accounts, slots, lead time, nudge delay |
| `src/time.js`                 | Jakarta wall-clock time, WIB formatting, the next slot                   |
| `src/store.js`                | the JSON store, atomic writes, one change at a time                      |
| `src/blobs.js`                | storing an image by content hash; JPEG and PNG only for now              |
| `src/imagesize.js`            | reading the pixel size out of a JPEG or PNG header                       |
| `src/post.js`                 | turning a draft into a queued post; validation                           |
| `src/queue.js`                | the states a post may move through, and the history entry for each move  |
| `src/approval.js`             | the gate: sending the message, reading a reply, expiry, batch approval   |
| `src/render.js`               | the wording of every message, as plain text                              |
| `src/page.js`                 | the approval page: one HTML document, built from the queue               |
| `src/due.js`                  | the read-only answer: what needs him now, and the next slot              |
| `src/publish.js`              | the one place a post becomes delivered                                   |
| `src/publishers/`             | the reminder publisher; platform adapters go here later                  |
| `src/scheduler.js`            | the tick: what is due now, and the loop that runs it                     |
| `src/transports/`             | the optional message channel: console, http                              |
| `src/server.js`               | the HTTP face: the page, the due summary, posts, replies, blobs          |
| `src/cli.js`, `bin/kenong.js` | the command line                                                         |

The tick is idempotent: every step is keyed off a state that the step itself moves, so running it twice in the same minute sends one message, not two.

## Run it

```sh
cp kenong.example.json kenong.json      # accounts, slots, lead time, public_url
export KENONG_TOKEN="$(head -c 32 /dev/urandom | base64)"       # the API token
export KENONG_PAGE_KEY="$(head -c 32 /dev/urandom | base64)"    # the approval page's key
node bin/kenong.js check                # config is read and checked, nothing runs
node bin/kenong.js draft --account buildclub.indo --caption-file caption.txt --image photo.jpg --at 2026-12-20T19:30
node bin/kenong.js due                  # what needs him now, and the next slot
node bin/kenong.js queue
node bin/kenong.js serve --port 8787    # the ticker, the approval page and the API
```

`serve` refuses to start without both secrets: `KENONG_TOKEN` for the API, `KENONG_PAGE_KEY` for the page. `--insecure` skips the token check for a local run on your own machine and nothing else; `--no-page` runs the API without the page. Neither secret belongs in the config file.

Config fields: `data_dir`, `slots` (times of day in WIB), `approval_lead_minutes` (how long before its slot a draft is put in front of you), `nudge_after_minutes` (the one nudge after a reminder), `transport` (`console` or `http`, optional now that the page carries the approvals), `public_url` (the address Kenong is reached at, for the page link in `/api/due`), `accounts` (`id`, `platform`, optional `note` and `max_caption`).

## HTTP API

The API needs `authorization: Bearer $KENONG_TOKEN` on every route except `/api/health`. The page is not part of the API: it needs its key in its own path instead.

| Route                                  | What it does                                                                             |
| -------------------------------------- | ---------------------------------------------------------------------------------------- |
| `GET /api/health`                      | is it up, how many posts sit in each state, and whether the page is on                   |
| `GET /api/due`                         | what needs him now, the next slot, and the page link                                     |
| `GET /api/slots`                       | the configured slots and the next one                                                    |
| `GET /api/posts`                       | the queue, oldest slot first; `?state=` filters                                          |
| `GET /api/posts/<id>`                  | one post with its events                                                                 |
| `POST /api/posts`                      | draft a post: `account`, `caption`, `scheduled_at` (WIB), `image_path` or `image_base64` |
| `POST /api/posts/<id>/reply`           | `{"text": "approve"}` or `{"action": "edit", "caption": "..."}`                          |
| `POST /api/approve-batch`              | `{"ids": ["post-...", "post-..."]}`                                                      |
| `POST /api/tick`                       | run the tick now                                                                         |
| `GET /api/blobs/<name>`                | the stored image                                                                         |
| `GET /approve/<page-key>/`             | the approval page                                                                        |
| `POST /approve/<page-key>/action`      | the page's own answers: `approve`, `edit` with a caption, `skip`, `now`, `next`, `done`  |
| `GET /approve/<page-key>/image/<name>` | the image, for the page                                                                  |

## Tests and checks

```sh
npm test          # node --test, no test framework to install
npm run coverage  # line coverage 99.2%, branch 94.5% at this landing
npm run lint      # eslint, flat config, no preset packages
npm run format    # prettier --check
npm run check     # node --check over every source file
```

The tests that matter most are behavioural: an unapproved draft at its slot posts nothing and becomes a reminder; an approved one is delivered; a tick run twice sends one message; a batch approval skips the posts whose slot has already passed; a failed send leaves the draft alone so the next tick retries. The page has its own tests for the three answers, the escaping of a caption that contains markup, the image size line, and the case where the image is missing from disk. `test/invariants.test.js` runs 40 seeded simulations of random timing and random replies and asserts that no post is ever published without an approval, plus a fuzz over reply text and a 300-post load tick.

## Roadmap

- Instagram publishing: Content Publishing, two calls per post, Standard Access for an account you own, a long-lived token.
- Telegram publishing: a bot in the channel or group, no review.
- LinkedIn member posting, and YouTube uploads once there is video in the queue.
- X stays a reminder. It charges per post and Kenong will not bill per post.
- A catch-up window for API posts that came due while the process was down, so a missed slot becomes a reminder rather than a silent hole.
- Per-platform image checks on the approval page: format, size and aspect for the account the post is for, so a wrong crop is caught before it goes out.
- A chat adapter for the approvals, if the page turns out to be one tap too many on a busy day. The transport seam is still there.
- Per-account posting windows, and more than one person approving.

The reasoning behind each design choice, with the platform facts and the date they were read, is on the review page: <https://vanipy.com/kaji/kenong/>.

## License

AGPL-3.0. See [LICENSE](LICENSE).

---

Built with AI assistance. Not everything by Irvan.
