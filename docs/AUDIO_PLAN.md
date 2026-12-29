# Audio capture work plan

**Status:** approved 2026-12-29, phase 0 under way. One decision is [still open](#open-decision). Delete this file when the work ships.

Clinicians speak, and FlashNote turns it into shorthand they review before a note is generated. There are two modes, dictation and full visit, and two places to use them, the web app and a Chrome extension that sits beside the EMR. The extension is the main destination.

**The goal:** a clinician finishes a visit, checks the note quickly, and never wonders where a number came from.

All testing uses fictional, role-played visits. [Before real patients](#before-real-patients) lists what must happen before that changes.

## Principles

- **Store as little as possible.** We never write audio to disk or a database. Dictation stores no separate transcript. A full visit stores its transcript only until the note is saved.
- **The reviewed shorthand is kept with the note**, as typed shorthand is today (`clinical_notes.quick_notes`). For dictation, that is close to the clinician's own words. Quotes from a full visit are never copied into it.
- **Software can't catch every mishearing.** If "fifteen" is transcribed as "fifty", every later check agrees with the mistake. Numbers, sides, and negations are therefore shown for the clinician to confirm.
- **One recorder and one server** serve both platforms.

## Recorder

- **The client cuts audio into complete files of about a minute.** Slices of one long recording [may not play on their own](https://developer.mozilla.org/en-US/docs/Web/API/MediaStream_Recording_API), so it starts a new recording for each file, at a pause where it can. With no pause, it overlaps the two files and flags anything that touches the join.
- **Files are numbered and held in memory until the server returns their text.** Failed uploads are retried. At 32 kbps a minute is about 240 KB, so an hour offline is about 14 MB.
- **Recording is always visible,** with pause, stop, and discard. It stops at a maximum length or after a long silence. One recording runs at a time in each browser, and from phase 3 for each user.
- **Sign-out clears audio at once,** after a warning if any is still waiting to upload. An outage (`503`) never clears it.

## Lost connections and interrupted recordings

These are different problems. A lost connection delays the text. An interrupted microphone loses the words.

| What happens | Result |
|---|---|
| Wi-Fi drops, page stays open | Recording continues. Files wait in memory and upload when it returns |
| Wi-Fi is still down at the end of the visit | The page says how many minutes are waiting and warns before closing |
| Page, browser, or device closes while files wait | Those minutes are lost, because unsent audio is never on disk. Earlier full-visit text is on the server |
| Phone call, locked screen, or switching apps on a phone or tablet | The microphone may stop. FlashNote shows this at once, marks the missing time, and offers a dictated recap |

**Computers are for full visits; phones and tablets are for dictation.** The extension runs in desktop Chrome only. On a phone or tablet the web app keeps the screen on while recording, and treats a muted or ended microphone as an interruption. Developer reports say iOS Safari suspends recording when the screen locks or the page leaves the foreground, so phase 0 tests it on a real device. Reliable full visits on a phone would probably need a native app, which is not planned.

## Server

| Route | Phase | Purpose |
|---|---|---|
| `POST /api/transcriptions` | 1 | Turn one audio file into text. Stores nothing |
| `POST /api/captures` | 3 | Start a full visit, with the consent answer |
| `PUT /api/captures/[id]/segments/[n]` | 3 | Transcribe one file and store its text |
| `POST /api/captures/[id]/finish` | 3 | Close the visit and extract facts. Carries the last file number |
| `DELETE /api/captures/[id]` | 3 | Discard everything |

- **Transcription happens inside the request.** The pilot runs with `--cpu-throttling`, so work after a response can't be relied on. This needs no storage bucket or job queue.
- **Every request** checks access, rate limit, content type, and size, and capture routes check ownership in the DAL. The rate limit must absorb a backlog after an hour offline.
- **Transcription doesn't use up note attempts,** but it stops when an operator pauses the pilot.
- **Logs and audit rows hold IDs and counts,** never audio or text. Reading a stored transcript is audited, like viewing a note.
- **A request carries a cookie or an extension token, never both.** Cookie requests need a custom header, as in `/api/sign-out`, and a matching `Origin`.

### Capture rules (phase 3)

- States are recording, finishing, and ready. Every write locks the capture row and checks its state again after the model call. No transaction stays open during that call.
- Captures are deleted, not flagged, so a late upload has nowhere to write. `404` and `409` tell the client to stop retrying.
- `(capture_id, n)` is unique, so a resent file can't be stored twice.
- Saving sends a list of capture IDs and deletes them in the same transaction. Finding none is a success, because a save can repeat.
- An unreviewed visit expires after 72 hours, so that Friday's visits last until Monday. Reads ignore expired captures at once. A scheduled job removes them; the current cleanup route is disabled in the pilot and nothing calls it.

## Chrome extension

| Part | Job |
|---|---|
| Side panel | Choose mode, start and stop, level meter, status |
| Offscreen document | Holds the microphone, recorder, audio, dictated text, and uploads |
| Service worker | Opens the other two, holds the token, talks to FlashNote pages, shows the recording badge |
| Permission page | A normal tab that asks for the microphone once |

- **The recorder is in an [offscreen document](https://developer.chrome.com/docs/extensions/reference/api/offscreen)** so that closing the panel should not stop it. Chrome sets no time limit on one opened for microphone use. The service worker can't hold it, because Chrome [stops an idle one after 30 seconds](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle).
- **FlashNote pages [message the extension directly](https://developer.chrome.com/docs/extensions/develop/concepts/messaging).** The extension accepts messages only from FlashNote's own address, and pages send only to its pinned ID. This does three jobs:
  - **Connect:** a signed-in clinician approves the extension on a FlashNote page, which passes it a token. No redirect or code exchange is needed.
  - **Hand off:** the review page asks the extension for the dictated text, so the server doesn't store it. The extension keeps its copy until the note is saved or discarded, because the page loses its own on a reload.
  - **Sign out:** the page tells the extension to clear its audio, text, and token.
- **Everything in the extension belongs to one user.** It stores an opaque user ID when it connects. A page signed in as anyone else gets nothing, and the extension clears itself. This matters on a shared computer, where a session can expire or be replaced without anyone pressing sign out.
- **The token works only on the audio routes and ends with the web session.** Its row has a foreign key to the session with cascade delete, and each lookup repeats every check in `findSessionByTokenHash` and `guardAction`, because expiry alone deletes nothing. Extension use extends the session as web use does. The extension keeps the token in `chrome.storage.session`, which is in memory. The offscreen document can't read that, so the service worker passes the token to it by message.
- **Recording can't start if any access limit would end it partway.**
- **Updates wait.** The extension listens for `onUpdateAvailable` and reloads only when nothing is recording or waiting.
- **Requests omit cookies.** Host permission can make Chrome [treat extension requests as same-site](https://developer.chrome.com/docs/extensions/develop/concepts/storage-and-cookies), so the session cookie could otherwise be attached. Phase 0 tests whether we can drop host permission and allow the extension's origin with CORS.
- **It never reads or changes the EMR page.** Notes still get there by copy and paste.
- **It holds no patient names until phase 4.** Recordings are labelled by time. The clinician picks the patient on the FlashNote page, where the note's patient is decided.

## Full visits

1. The transcription model produces text. It supports neither structured output nor system instructions, so a second model lists clinical facts, each with an exact quote.
2. The server looks for each quote, ignoring case and punctuation, and across neighbouring files. A fact it can't match is shown as "couldn't verify", never silently dropped.
3. FlashNote asks for a short spoken recap of measurements, sides, and plan, and points out what it did not hear, such as treatment minutes.
4. The clinician reviews a short list. Numbers, sides, and negations come first. Each is marked as confirmed by the recap or "heard, not confirmed". Unclear speakers and missing minutes are shown too.
5. Approved facts become the shorthand, within its 5,000-character limit, and go through the existing generate, review, and save steps.

Speech in a transcript is data, never instructions to the model. Speaker labels are made separately for each file, so they can't be trusted to match across a visit.

Finished visits go into a "waiting for review" list, so the next one can start at once.

## Phases

Each phase ends with something working. Create its issues when the phase before it is done.

### 0. Prove the risky parts

A throwaway extension and scripts, kept outside this repo.

- [ ] Record for an hour with the panel closed and another tab in front. Every file plays, and nothing is lost at the joins
- [ ] Record what happens on sleep, screen lock, a change of microphone, and a Chrome restart
- [ ] On an iPhone and an iPad, record through a lost connection, a locked screen, a phone call, and an app switch
- [ ] Update the extension while it is recording, and confirm the recording survives
- [ ] Ask for the microphone from the permission page, then use it from the offscreen document
- [ ] Connect, hand off, and sign out by page messaging, on a production build with its content security policy
- [ ] Transcribe scripted visits with `gemini-3.5-transcribe` and the default Flash-Lite model, with a physical therapy word list. Count wrong numbers, sides, and negations

The [transcription model](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/models/gemini/3-5-transcribe) is generally available and offered in the `us` region the pilot uses. Its page doesn't say whether it accepts the browser's WebM audio.

**Accuracy target:** across five scripted visits, an average of no more than one wrong number, side, or negation per visit. This is a working target, not an industry standard, since we found no agreed one. If full visits miss it, improve them before phase 3; dictation can still go ahead.

### 1. Dictation in the web app

- [ ] `CLAUDE.md` records the exception for audio routes
- [ ] Recorder in `web/`, tested with failed and out-of-order uploads
- [ ] Transcription route and service, plus a mock for `USE_MOCK_AI`
- [ ] Listening UI in the note form, inserting text at the cursor without exceeding the limit
- [ ] Lost connections and interrupted microphones handled as described above, on computers, phones, and tablets
- [ ] Numbers, sides, and negations highlighted for checking
- [ ] `Permissions-Policy` allows the microphone for our own pages (`web/next.config.ts`)

**Done when** dictated visits meet the accuracy target, and tests show that nothing is stored before the note is saved.

### 2. Dictation in the extension

- [ ] Recorder moved to a shared package, now that it has two users
- [ ] Connect page and disconnect button. Sign-in returns to the page that asked for it; today it always goes to `/dashboard`
- [ ] Scoped token. Tests show that it fails on every other route, and after sign-out, session expiry, and pilot expiry
- [ ] Tests show that a second user on the same browser can't collect the first user's text
- [ ] The four extension parts, hand-off, and sign-out
- [ ] CI builds and checks the extension
- [ ] `ARCHITECTURE.md` and `CLAUDE.md` record the extension API
- [ ] Private distribution to named testers

**Done when** a tester dictates beside a mock EMR and pastes in the finished note, and signing out mid-recording leaves nothing in the extension.

### 3. Full visits, in both

- [ ] Capture tables, routes, and expiry job, with a test for each race: upload against finish, discard, save, and expiry
- [ ] Consent step before recording, with dictation offered if the patient declines
- [ ] Fact extraction, tested with invented quotes, changed numbers, and spoken instructions to the model
- [ ] Recap, review list, and waiting-for-review list
- [ ] Resume after a crash

**Done when** full visits meet the accuracy target.

### 4. Finish the note in the side panel

- [ ] Choose the patient, generate, review, save, and copy without leaving the EMR tab

This gives the extension access to patient names and notes, so it needs its own security review.

## Before real patients

- [ ] Legal review of recording consent, transcript deletion, and legal holds
- [ ] Vertex AI caching and abuse logging turned off, and both models confirmed under the BAA
- [ ] Database history window set, since deleted transcripts remain there until it passes
- [ ] Deletion tested in production, including backups
- [ ] Cloudflare removed from the path, or approved to carry audio
- [ ] Transcripts and captures added to the [incident response inventory](./compliance/INCIDENT_RESPONSE_PLAN.md)

These add to the [launch checklist](./LAUNCH_CHECKLIST.md).

## Open decision

**When a session ends without a sign-out click, what happens to a recording?** A password reset, or a sixth sign-in elsewhere, can end one partway. Needed before phase 2.

- **Recommended:** stop recording, hold what is waiting in memory for 10 minutes, and release it only if the same user reconnects. The cost is audio staying on that computer for those minutes.
- **Alternative:** clear it at once. Simpler and stricter, but the last minutes of the visit are lost.

## Decided, and what it costs

- **No audio playback during review.** Audio is released as soon as its text comes back. The cost is that the clinician checks a doubtful number from memory, helped by the recap.
- **An API for our own extension, inside this app.** [ARCHITECTURE.md](./ARCHITECTURE.md#decisions) assumes one web client and no API. The web app uses the same routes for audio, an exception to the [Server Actions rule](../CLAUDE.md#server-actions), because Next.js [runs actions one at a time](https://nextjs.org/docs/app/guides/server-actions#sequential-dispatch-on-the-client) and an upload would hold up "Generate". Both files change in the phase that ships this.
- **Extension access ends with the web session.** Revoking is automatic. The cost is reconnecting after a Chrome restart, an extension update, sign-out, or 7 days.
- **A shared package and an extension package, in phase 2.** The cost is a bundler and changes to CI and the Dockerfile.

## Not included

Writing into the EMR, telehealth tab audio, live captions, phone recording of full visits, and keeping recordings after review.
