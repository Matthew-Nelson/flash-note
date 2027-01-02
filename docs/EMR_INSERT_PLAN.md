# Right-click insert: work plan

**Status:** approved 2027-01-02. Phase 1 is built; phase 2 is next. Delete this file when the work ships.

The PT reviews a note in the side panel, right-clicks a field in their EMR, and picks FlashNote ▸ Insert Subjective, Objective, Assessment, Plan, or full note here. The panel confirms, or explains the refusal and suggests copying.

## Agreed with the owner

- The first store release includes right-click insert. The wrapper is not published alone.
- Inserting works before and after the note is saved in FlashNote.
- The extension checks messages with hand-written code, not Zod: one small message, no bundler. This is a narrow exception to Rule 3. Revisit if message types multiply or the extension gains a build step.
- No new test dependencies. The demo EMR imitates rich editors instead.
- No undo message. Chrome's undo history covers the whole page, not one field, with or without us.
- Not now: filling four fields at once, panel Insert buttons, click-to-place, a shortcut, billing codes.

## Waiting for the owner

- Closing issue #297 when phase 2 merges, because PTs no longer add an EMR.
- Whether to host the demo EMR publicly (phase 4).

## Must never happen

- Selected or existing text replaced, or the chart saved.
- Anything read from the EMR sent to FlashNote, including to the framed app.
- Note text in extension storage, logs, URLs, or the service worker.
- A host permission added to make a test pass.

## Message, web app to panel

    { type: 'flashnote:note', v: 1, saved: boolean,
      sections: { subjective?: string, objective?: string, assessment?: string, plan?: string },
      full: string }          // same text as Copy All, built by the web app
    { type: 'flashnote:clear', v: 1 }

The panel accepts it only from its own frame (`event.source`) at the app's exact origin. It rejects unknown keys, wrong types and oversized text. Generated sections can be up to 100,000 characters (`web/src/lib/schemas/notes.ts`).

## Evidence (Chrome 159 and Chromium 156, 2027-01-02)

- **A right-click menu choice grants access by itself.** Confirmed by hand: access was false, the insert worked, access was true. So `openPanelOnActionClick: true` can stay as it is.
- `activeTab` covers the page's own origin and same-origin and `srcdoc` frames. Subdomain, cross-origin and sandboxed frames are refused; confirmed by hand for cross-origin.
- **Plain fields need `document.execCommand('insertText')`; rich editors need a synthetic `paste` event.** Tested with Quill, ProseMirror, Lexical, Slate, Draft.js, CKEditor 5 and TinyMCE. TinyMCE does not claim the paste, so the code falls back to typing.
- **Reading the screen back does not prove a save.** Typing into Slate showed the text while its data stayed empty. Lexical lost line breaks, which the prototype's whitespace-blind check missed.
- After inserting into a plain field, blur and refocus it. A synthetic `change` event left old text in the form's data after an undo.
- On macOS a right-click selects the word under the cursor. Collapse the selection first, or it is replaced.
- `executeScript` can return a null result after a navigation. Treat anything but `ok === true` as not confirmed.
- No new install warning for `activeTab`, `scripting` and `contextMenus`.
- **Not tested:** two windows with panels open. Both would hear the menu click.

The prototype behind these findings is local and unpublished: `spike/fill-emr/` in the owner's main checkout. `ext/page.js` and `ext/panel.js` hold the insert and message code; `t1`-`t9.mjs` reproduce the findings through `cdp.mjs`, which can click the toolbar icon.

## Phase 1: Demo EMR

- Static pages in `extension/demo-emr/`, labelled as a demo, with a fictional patient. `build.mjs` packages only `src/`, so it leaves them out.
- Separate S/O/A/P fields, one big note box, pre-filled text, a length limit, a one-line field, rich text, a frame from another site.
- One field whose form data updates only on `change`.
- One field that handles paste but shows typed text without keeping it, like Slate. It adds pasted text at the end and ignores the selection, so it can't show whether an insert would replace selected text. Test that in the other fields.
- `server.mjs` serves it on this computer only, and says how to run it. One port is two sites to Chrome, `127.0.0.1` and `localhost`, so the frame needs no second server.
- Each form shows what it would submit. A test reads the same thing with `new FormData(form)`. Reading it does not move focus, so the `change` field's stale data can be seen.

**Done when** the pages run locally and report their submitted values (`web/tests/e2e/demo-emr.spec.ts`).

## Phase 2: Inserting (`extension/`)

- Manifest: `activeTab`, `scripting`, `contextMenus`, and icons made from `web/public/`.
- Menu on text fields, always shown. A choice with the panel closed opens it.
- `panel.js`: message check, note in memory, and only the panel in the clicked tab's window inserts. Write that failing test first.
- Clear the note on `flashnote:clear` and whenever the frame loads a page.
- `insert.js`: injected into the clicked frame; compares line by line; returns only a code.
- Status bar outside the frame, in live regions that are always present: "Unsaved draft ready" or "Note ready", then the result.
- Docs: `CLAUDE.md` (the copy-and-paste decision, the Rule 3 exception), `ARCHITECTURE.md`, `ROADMAP.md`, `compliance/TESTING_STRATEGY.md`.

**Done when** tests cover inserting, each refusal, bad messages, wrong sender, two windows, and clearing.

## Phase 3: Sending the note (`web/`)

- `GeneratedNote.tsx`: send `currentEdits`, which include a section still being edited.
- `ClientNoteDetail.tsx`: the same. `EditableNoteSection` must report open edits, or an older text than the PT sees could be inserted.
- Match sections by title. Any other section appears only in `full`.
- Send only when the parent frame is a `chrome-extension://` origin (`location.ancestorOrigins`). The CSP already limits who can frame the app to `EXTENSION_ID`.
- Send `clear` on unmount, discard, sign-out (`flashnote:logout`) and a different user's sign-in.

**Done when** the app's real message passes the extension's own check in a test, and e2e covers drafts, saved notes and sign-out.

## Phase 4: Release preparation

- `LAUNCH_CHECKLIST.md`: the manual menu test, a listing that leads with inserting, permission reasons, and the "only frames the app" text.
- The owner uploads, submits, and decides on hosting. The privacy policy is still a placeholder.

## Order

1 → 2 → 3 → 4. Phase 2's tests use phase 1's pages, and phase 3's tests use phase 2's message check. Phase 3's code can be written beside phase 2, because the message is fixed above, but it merges after it.

## Defaults not yet questioned

- Inserting a section twice adds it twice.
- Unresolved number warnings don't block inserting, the same as Copy All.
- The native menu stays a manual test. Real EMRs are unproven, so the listing names none.
