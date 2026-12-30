# Audio capture work plan

**Status:** approved 2026-12-29, phases 0 and 1 under way. One decision is [still open](#open-decision). Delete this file when the work ships.

Clinicians speak, and FlashNote turns it into shorthand they review before a note is generated. There are two modes, dictation and full visit, and two places to use them, the web app and the [Chrome extension](./ARCHITECTURE.md#browser-extension), whose side panel shows the app beside the EMR. The extension is the main destination.

**The goal:** a clinician finishes a visit, checks the note quickly, and never wonders where a number came from.

All testing uses fictional, role-played visits. [Before real patients](#before-real-patients) lists what must happen before that changes.

## Principles

- **Store as little as possible.** We never write audio to disk or a database. Dictation stores no separate transcript. A full visit stores its transcript only until the note is saved.
- **The reviewed shorthand is kept with the note**, as typed shorthand is today (`clinical_notes.quick_notes`). For dictation, that is close to the clinician's own words. Quotes from a full visit are never copied into it.
- **Software can't catch every mishearing.** If "fifteen" is transcribed as "fifty", every later check agrees with the mistake. Numbers, sides, and negations are therefore shown for the clinician to confirm.
- **One recorder and one server** serve both platforms, and both are in the web app.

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
- **Every request needs a custom header,** as in `/api/sign-out`. It names the user the recording belongs to, and the server refuses it if someone else is now signed in.

### Capture rules (phase 3)

- States are recording, finishing, and ready. Every write locks the capture row and checks its state again after the model call. No transaction stays open during that call.
- Captures are deleted, not flagged, so a late upload has nowhere to write. `404` and `409` tell the client to stop retrying.
- `(capture_id, n)` is unique, so a resent file can't be stored twice.
- Saving sends a list of capture IDs and deletes them in the same transaction. Finding none is a success, because a save can repeat.
- An unreviewed visit expires after 72 hours, so that Friday's visits last until Monday. Reads ignore expired captures at once. A scheduled job removes them; the current cleanup route is disabled in the pilot and nothing calls it.

## Chrome extension

The side panel already shows the real app with the web login. Recording inside it would stop when the panel closes, so the recorder runs in a hidden page of the extension, an [offscreen document](https://developer.chrome.com/docs/extensions/reference/api/offscreen). That page does what the panel does: it frames FlashNote, at a new `/recorder` address.

| Part | Job |
|---|---|
| Note form, in the panel or a tab | Start and stop, level meter, status, and the text |
| Recorder page, framed in the offscreen document | Holds the microphone, recorder, audio, and uploads |
| Panel page | Opens the offscreen document when the app asks |
| Service worker | Shows the recording badge |
| Permission page | A normal tab that asks for the microphone once |

- **The recorder is the web app's own code.** It uses the web login and the same routes, so there is no extension token, connect page, shared package, or bundler. Recorder fixes ship with a web deploy, not a store release.
- **The two pages talk over a `BroadcastChannel`,** as sign-out already does. The panel page accepts a request to open the recorder only from the frame it created, at FlashNote's address.
- **Closing the panel doesn't stop a recording.** Dictated text waits in the recorder page until a note form takes it, so reopening the panel brings it back. The offscreen document closes once nothing is recording or waiting.
- **Signing out in any window clears the recorder,** because it hears the same message as every other window.
- **A recording belongs to one user.** The recorder page keeps the opaque ID of the user who started it. It gives text only to a form for the same user, and clears itself if someone else signs in. This matters on a shared computer, where a session can expire or be replaced without anyone pressing sign out.
- **Recording can't start if any access limit would end it partway.**
- **Updates wait.** The extension listens for `onUpdateAvailable` and reloads only when nothing is recording or waiting.
- **Audio needs no access to the EMR page.**

**Tested** on 2026-12-29 with a throwaway copy of the extension and a stand-in server, in Chromium 153: the framed page recorded, uploaded with an `HttpOnly`, `SameSite=Lax` cookie, and heard sign-out, including with third-party cookies blocked. Only the extension held the microphone permission. A seven-minute recording also kept its full length, with no slowed timers. An hour is still to be proved in phase 0.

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
- [x] Record and upload with the web login from a FlashNote page framed in the offscreen document, and hear a sign-out there
- [ ] Repeat that with the real app, on a production build with its content security policy
- [ ] Transcribe scripted visits with `gemini-3.5-transcribe` and the default Flash-Lite model, with a physical therapy word list. Count wrong numbers, sides, and negations

The [transcription model](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/models/gemini/3-5-transcribe) is generally available and offered in the `us` region the pilot uses. It accepts the WebM and MP4 that browsers record.

**First trial,** on 2026-12-30 with made-up visits read by macOS voices, which are clearer than a clinic:

- Every number, side, and negation was right in a six-minute visit and a 47-second dictation. A spoken correction, from 50° to 40°, was kept.
- **"Abduction" and "adduction" were confused.** With the word list, one of two runs swapped two strength grades between them. Without it, both were written as "abduction". The result reads normally, so nobody would notice without checking.
- Silence and steady noise returned no text.
- A word list that held "drop arm test" once added a "test" that nobody said.

**Accuracy target:** across five scripted visits, an average of no more than one wrong number, side, or negation per visit. This is a working target, not an industry standard, since we found no agreed one. If full visits miss it, improve them before phase 3; dictation can still go ahead.

### 1. Dictation in the web app

- [x] `CLAUDE.md` records the exception for audio routes
- [x] Recorder in `web/`, tested with failed uploads and lost connections
- [x] Transcription route, plus a mock for `USE_MOCK_AI`
- [x] Transcription with the real model, behind an [operator switch](./LAUNCH_CHECKLIST.md#dictation)
- [x] Controls in the note form. Text goes in at the cursor and is never cut short; past the limit, the form says how much to remove
- [x] The listening UI: a microphone button that opens into a bar of logo frames, which move with the voice
- [ ] A warning before sign-out while audio is still waiting
- [ ] Lost connections and interrupted microphones handled as described above, on computers, phones, and tablets
- [ ] Numbers, sides, negations, and abduction or adduction highlighted for checking
- [x] `Permissions-Policy` allows the microphone for our own pages (`web/next.config.ts`)

**Done when** dictated visits meet the accuracy target, and tests show that nothing is stored before the note is saved.

### 2. Dictation in the extension

- [ ] Recorder page, offscreen document, permission page, and recording badge
- [ ] `microphone` in the `allow` list of the frame that records
- [ ] One recording at a time in each browser
- [ ] Tests show that a recording survives closing the panel, and that its text reaches the reopened one
- [ ] Tests show that a second user on the same browser can't collect the first user's text or upload their audio
- [ ] `ARCHITECTURE.md` describes the recorder page
- [ ] Private distribution to named testers

**Done when** a tester dictates beside a mock EMR and pastes in the finished note, and signing out mid-recording leaves nothing in the extension.

### 3. Full visits, in both

- [ ] Capture tables, routes, and expiry job, with a test for each race: upload against finish, discard, save, and expiry
- [ ] Consent step before recording, with dictation offered if the patient declines
- [ ] Fact extraction, tested with invented quotes, changed numbers, and spoken instructions to the model
- [ ] Recap, review list, and waiting-for-review list
- [ ] Resume after a crash

**Done when** full visits meet the accuracy target.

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

- **Recommended:** stop recording, hold what is waiting in memory for 10 minutes, and upload it only if the same user signs in again. The cost is audio staying on that computer for those minutes.
- **Alternative:** clear it at once. Simpler and stricter, but the last minutes of the visit are lost.

## Decided, and what it costs

- **No audio playback during review.** Audio is released as soon as its text comes back. The cost is that the clinician checks a doubtful number from memory, helped by the recap.
- **Route Handlers for audio, inside this app.** This is an exception to the [Server Actions rule](../CLAUDE.md#server-actions), because Next.js [runs actions one at a time](https://nextjs.org/docs/app/guides/server-actions#sequential-dispatch-on-the-client) and an upload would hold up "Generate". `CLAUDE.md` changes in the phase that ships this.
- **Extension audio uses the web login, not a token of its own.** Access ends with the web session. The cost is that the recorder page holds the full login rather than an audio-only pass, as the side panel already does.

## Not included

Writing into the EMR, telehealth tab audio, live captions, phone recording of full visits, and keeping recordings after review.
