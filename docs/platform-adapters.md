# Publishing adapters

Four adapters exist: Instagram, Telegram, LinkedIn (member profile) and YouTube. Each one is a publisher behind the same seam the reminder path uses, so the queue, the gate, the history and the approval page do not change when an account switches from a reminder to a real platform.

**Nothing here has been created, registered or called.** No app was made on any platform, no token exists, and no post was published. Every adapter was tested against recorded responses, never against the live platform. The platform rules quoted below come from each platform's own developer documentation, read on 12 Dec 2026, and they change without notice.

## How an account gets an adapter

In the config, an account names its publisher:

```json
{
  "accounts": [
    { "id": "buildclub.indo", "platform": "instagram", "publisher": "instagram" },
    { "id": "whatsapp-broadcast", "platform": "whatsapp" }
  ]
}
```

`publisher` is `reminder` (the default), `instagram`, `telegram`, `linkedin` or `youtube`. X is refused on purpose: it charges per post, so it stays a reminder.

The credential lives in the environment, never in the config, and the process refuses to start without it: `serve` and `check` name the variable that is missing instead of waiting for a slot to fail.

## What happens when a platform says no

Every failure is classified, recorded on the post, and answered in one of two ways:

| Failure                       | Class                      | What the queue does                                                                                  |
| ----------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------- |
| Token rejected or expired     | `PlatformAuthError`        | Falls back to a reminder, with the reason on it                                                      |
| Missing permission or scope   | `PlatformScopeError`       | Falls back to a reminder, with the reason on it                                                      |
| Post refused by the platform  | `PlatformRejectedError`    | Falls back to a reminder, with the reason on it                                                      |
| Rate limit or quota           | `PlatformRateLimitError`   | Retries on the next tick, up to `platform_retry_limit` (3 by default), then falls back to a reminder |
| Platform down, network failed | `PlatformUnavailableError` | Retries on the next tick, then falls back to a reminder                                              |
| Anything else                 | `PlatformRequestError`     | Falls back to a reminder                                                                             |

A quota that is spent is not retryable and falls back immediately. Every attempt is written to the post's event log with the platform, the class, the platform's own code, the message and the attempt number, so the history says which of these happened rather than "failed".

## Instagram

- **Credentials:** `KENONG_INSTAGRAM_TOKEN` (a long-lived access token) and `KENONG_INSTAGRAM_USER_ID`.
- **Account type:** an Instagram professional account (Business or Creator). A Meta app that serves only accounts you own stays in Standard Access, so there is no App Review and no Business Verification.
- **Calls:** create a media container from a public image URL, poll the container until it is `FINISHED`, then publish it. Two calls plus the poll, as the platform documents.
- **Limits:** 100 API-published posts per rolling 24 hours. Images must be JPEG on a public URL: Kenong refuses a PNG before calling, and the image is served at `/media/<content-hash>`, which is public because Meta fetches it itself.
- **Setup, roughly:** create the Meta app and add the Instagram product (10-15 minutes), confirm the account is professional and generate a long-lived token (5-10 minutes), then set the two variables (2 minutes). About 20-30 minutes.
- **What breaks if the rules change:** the token lasts 60 days and has to be refreshed, which is the thing that will actually lapse; the pinned Graph version (`v23.0`) is retired on Meta's schedule, and then every call fails with a 400 until the version in `src/platforms/instagram.js` is bumped; the daily post cap; and the public-JPEG-URL requirement, which is why `public_url` is mandatory for this adapter.

## Telegram

- **Credentials:** `KENONG_TELEGRAM_BOT_TOKEN` and `KENONG_TELEGRAM_CHAT_ID` (a channel username, a group id, or a numeric chat id).
- **Account type:** none beyond a Telegram account to create the bot. A bot from @BotFather, added to the channel or group with permission to post; for a channel it has to be an administrator.
- **Calls:** one `sendPhoto` with the image bytes and the caption.
- **Limits:** captions hold 1024 characters, and Kenong refuses a longer one before calling rather than truncating it.
- **Setup, roughly:** create the bot with @BotFather (3 minutes), add it to the channel or group as an admin (2 minutes), read the chat id (2 minutes). About 10 minutes, and the only one of the four with no review step at all.
- **What breaks if the rules change:** the bot losing its admin rights answers 403 and the post falls back to a reminder; the Bot API itself changes rarely, which makes this the stablest of the four.

## LinkedIn

- **Credentials:** `KENONG_LINKEDIN_TOKEN` (an OAuth access token with `w_member_social`) and `KENONG_LINKEDIN_PERSON_ID`.
- **Account type:** your own member profile. Posts go out as the person, never as a company page; a company page needs the Community Management API, which is a separate application.
- **Calls:** register an image upload, send the bytes to the returned URL, then create the post that points at the image.
- **Limits:** 3000 characters of commentary, refused before the call when longer. The API is versioned: the request carries `LinkedIn-Version: 202512`.
- **Setup, roughly:** create the app (10 minutes), add the Share on LinkedIn product (5 minutes), run the OAuth flow for your own account (5-10 minutes). About 20-25 minutes.
- **What breaks if the rules change:** the `LinkedIn-Version` header has to stay inside the window LinkedIn supports, so an old pin eventually fails every call until it is bumped; access to `/rest/posts` is tied to the Share on LinkedIn product, which can be withdrawn; and the scope can change, which shows up as a 403 and falls back to a reminder.

## YouTube

- **Credentials:** `KENONG_YOUTUBE_TOKEN` (an OAuth access token with the upload scope). An optional `privacy` on the account (`public`, `unlisted`, `private`, default `public`).
- **Account type:** a Google account with a YouTube channel, and a Google Cloud project with the YouTube Data API v3 enabled.
- **Calls:** ask for a resumable upload URL with the video's metadata (the first line of the caption becomes the title, the caption becomes the description), then send the bytes to that URL.
- **Limits:** 100 uploads per day in their own quota bucket, resetting at midnight Pacific, which is 14:00 or 15:00 WIB. Descriptions hold 5000 characters.
- **Setup, roughly:** create the project and enable the API (10 minutes), set up the OAuth consent screen and add yourself as a test user (10-15 minutes), run the OAuth flow (5 minutes). About 30 minutes, the longest of the four.
- **The honest problem:** the queue holds images, and YouTube takes video. This adapter will send whatever bytes the post carries, so it will not be useful until the queue can hold a video file. It is written and tested, not usable.
- **What breaks if the rules change:** the quota is the binding constraint and it is shared with every other YouTube API call the project makes; an OAuth client left in testing status gets short-lived refresh tokens, so expect to re-authorise; and API versions are deprecated on Google's schedule.

## What is deliberately not here

- X: charges per post, so it stays reminder-only and the config refuses to name it.
- TikTok: publishes only privately until an app passes its audit.
- WhatsApp: no official way to post to a channel or a group at all.
- Company pages on LinkedIn, comment replies, analytics, and reading anything back from the platforms: each is another permission and another token.
