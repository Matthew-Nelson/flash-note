# FlashNote Design System — Paper, Ink, and Eucalyptus

Reference for visual design tokens, typography, and principles. The live source of truth is the code: `web/design-system/design-tokens-teal.css` (tokens), `web/design-system/components.css` (component classes), `web/design-system/workspace.css` (compact overrides for the signed-in pages), `web/design-system/tailwind-preset-teal.js` (Tailwind utilities), and `web/src/app/globals.css` (imports them and sets global focus and print styles).

---

## Color Palette

### Primary

| Token | Value | Usage |
|-------|-------|-------|
| `--fn-primary` | `#17614F` | Buttons, links, active states, brand |
| `--fn-primary-hover` | `#104639` | Button hover, interactive hover |
| `--fn-primary-light` | `#E3EFE6` | Light tints, selected states, ghost button hover |
| `--fn-primary-50` | `#EFF6EF` | Subtle backgrounds (editing state) |

### Accent

| Token | Value | Usage |
|-------|-------|-------|
| `--fn-accent` | `#275B70` | Secondary actions, Objective section accent |
| `--fn-accent-light` | `#E6EFF3` | Accent tints |

### SOAP Section Accents

| Token | Value | Section |
|-------|-------|---------|
| `--fn-soap-subjective` | `#17614F` | Subjective — eucalyptus |
| `--fn-soap-objective` | `#285975` | Objective — blue |
| `--fn-soap-assessment` | `#724257` | Assessment — plum |
| `--fn-soap-plan` | `#395B30` | Plan — olive |

### Neutrals

| Token | Value | Usage |
|-------|-------|-------|
| `--fn-slate-50` | `#F8F9F5` | — |
| `--fn-slate-100` | `#EEF1EA` | Subtle separators, hover bg |
| `--fn-slate-200` | `#D6DED7` | Default borders |
| `--fn-slate-300` | `#7B8982` | — |
| `--fn-slate-400` | `#58695F` | Placeholders, muted text |
| `--fn-slate-500` | `#495F55` | Secondary text |
| `--fn-slate-600` | `#41564D` | — |
| `--fn-slate-700` | `#293F36` | — |
| `--fn-slate-800` | `#17372F` | Headings, body text |
| `--fn-slate-900` | `#102E28` | Darkest text |

### Surfaces

| Token | Value | Usage |
|-------|-------|-------|
| `--fn-bg-surface` | `#F8F8F2` | Page background |
| `--fn-bg-card` | `#FFFFFF` | Card/panel backgrounds |
| `--fn-sidebar-bg` | `#123B32` | Sidebar background |
| `--fn-sidebar-text` | `#D5E7DC` | Sidebar inactive text |
| `--fn-sidebar-text-active` | `#FFFFFF` | Sidebar active text |

### Semantic

| Token | Value | Usage |
|-------|-------|-------|
| `--fn-success` / light / dark | `#116244` / `#ECFDF5` / `#395B30` | Success states |
| `--fn-error` / light / dark | `#B52832` / `#FEF2F2` / `#901521` | Error states |
| `--fn-warning` / light / dark | `#8C4E09` / `#FFFBEB` / `#804104` | Warning states |
| `--fn-info` / light / dark | `#275B70` / `#E6EFF3` / `#21516B` | Info states |

---

## Typography

### Font

**Plus Jakarta Sans** (400, 500, 600, 700) via `next/font/google`

Fallback: `-apple-system, BlinkMacSystemFont, sans-serif`

Display headings use Georgia. Transactional email uses the recipient’s system sans-serif.

### Scale

The signed-in pages override the scale. See [Signed-in workspace](#signed-in-workspace).

| Token | Public pages | Signed-in pages |
|-------|------|-------|
| `--fn-text-2xs` | 12px | 12px |
| `--fn-text-xs` | 12px | 12px |
| `--fn-text-sm` | 14px | 14px |
| `--fn-text-base` | 15px | 14px |
| `--fn-text-lg` | 18px | 16px |
| `--fn-text-xl` | 24px | 20px |
| `--fn-text-2xl` | 24px | 20px |

### Letter Spacing

| Token | Value | Usage |
|-------|-------|-------|
| `--fn-tracking-tight` | `-0.02em` | Headings |
| `--fn-tracking-normal` | `-0.01em` | Subheadings |
| `--fn-tracking-wide` | `0.04em` | Uppercase labels |
| `--fn-tracking-wider` | `0.08em` | Uppercase small labels |

---

## Spacing & Surfaces

### Border Radius

| Token | Public pages | Signed-in pages | Usage |
|-------|-------|-------|-------|
| `--fn-radius-sm` | 4px | 4px | Small elements |
| `--fn-radius-base`, `--fn-radius-md` | 6px | 4px | Default (buttons, inputs) |
| `--fn-radius-lg` | 10px | 4px | Cards, panels |
| `--fn-radius-xl` | 12px | 4px | Large containers |
| `--fn-radius-badge` | 20px | 20px | Badges, pills |

### Shadows

| Token | Value |
|-------|-------|
| `--fn-shadow-sm` | `0 1px 2px rgba(0,0,0,0.05)` |
| `--fn-shadow-base` | `0 1px 3px rgba(0,0,0,0.08), 0 1px 2px rgba(0,0,0,0.04)` |
| `--fn-shadow-md` | `0 4px 6px -1px rgba(0,0,0,0.08), 0 2px 4px -2px rgba(0,0,0,0.04)` |
| `--fn-shadow-lg` | `0 4px 12px rgba(0,0,0,0.08)` |

### Layout Dimensions

| Token | Value | Usage |
|-------|-------|-------|
| `--fn-sidebar-width` | 240px; 208px in the signed-in sidebar from `lg` | Sidebar. The drawer below `lg` keeps 240px |
| `--fn-context-panel-width` | 340px | Right context panel (token and `w-fn-context-panel` utility are defined; no component currently uses them) |

### Responsive Breakpoints

| Token | Value | Behavior |
|-------|-------|----------|
| `sm` | 640px | Single-column forms |
| `md` | 768px | Standard Tailwind breakpoint; the sidebar does not change here |
| `lg` | 1024px | Full sidebar visible (`hidden lg:flex` in `web/src/components/Sidebar.tsx`); below this it is an off-canvas drawer opened from the top bar hamburger (`lg:hidden` in `web/src/components/TopBar.tsx`) |
| `xl` | 1280px | Suggestions panel shown beside the SOAP sections (`hidden xl:block` in `web/src/components/notes/GeneratedNote.tsx`); below xl it stacks under them |

**Mobile sidebar strategy:** Below `lg`, the sidebar is hidden off-canvas and toggled via a hamburger button in the top bar. No icon-rail mode — full hide/show for simplicity.

**Tablet consideration:** PTs commonly use tablets between patients. The range below `lg` (1024px) uses the drawer sidebar and should remain usable single-column.

---

## Signed-in workspace

Everything under `/dashboard` is compact: more records on a screen, aligned columns, and lines instead of boxes and shadows. `DashboardShell` puts `fn-workspace` on its wrapper, and `web/design-system/workspace.css` overrides the shared tokens inside it. Landing, pricing, auth, and legal pages are outside the wrapper and keep the roomier values.

| Token | Mouse only | Any touch pointer | Usage |
|-------|-------|-------|-------|
| `--fn-control-h` | 32px | 44px | Buttons, fields, nav links |
| `--fn-control-h-sm` | 28px | 44px | Buttons inside rows and section headers |
| `--fn-bar-h` | 48px | 56px | Top bar |
| `--fn-row-pad` | 6px | 12px | Padding above and below a one-line row |
| `--fn-card-pad` | 12px | 12px | Card padding (16px on public pages) |

- **Touch.** Controls shrink only under `not all and (any-pointer: coarse)`. `any-pointer: fine` would also match a tablet with a trackpad and take away its 44px targets. Size controls with `min-h-fn-control`, not a fixed height. For the smaller size, add `[--fn-control-h:var(--fn-control-h-sm)]`. Give a short text link `touch-link`, which extends its touch area. `web/tests/e2e/touch-targets.spec.ts` checks the sizes.
- **Text.** Use four sizes: 12, 14, 16, and 20px. SOAP text is 16px with a 26px line. Fields use 16px text on phones, so that iOS does not zoom in.
- **Labels.** Use `label-caps` for column headers and section labels.
- **Tables.** `record-table` lays out each row as a grid, so the same cells form columns on a wide screen and two or three lines on a phone. Add a class with the column widths, such as `notes-table`. The table elements need explicit ARIA roles, because `display: grid` removes the built-in ones.
- **SOAP sections.** The draft, its loading placeholder, and the saved note share the classes in `web/src/components/notes/soap-section.ts`. From `xl`, the label sits in a gutter beside the text. Text lines stop at 720px.
- **Source panels.** Original session notes and saved patient context use the `--fn-primary-50` tint, which sets them apart from the note.
- **Current page.** The active sidebar link has a 3px pale green (`#D2EDAA`) bar on its left edge.
- **Alignment.** Content starts at the left edge, in line with the page title, and is not centered.

---

## Component CSS Classes

Component-level classes are defined in `web/design-system/components.css`. These compose design tokens into reusable styles:

| Class | Purpose |
|-------|---------|
| `input-field` | Text inputs, selects, textareas — border, radius, focus ring, placeholder color |
| `label` | Form labels — size, weight, color |
| `btn-primary` | Eucalyptus fill button — bg, text, hover, focus ring, disabled state |
| `btn-secondary` | Bordered button — border, text, hover bg, focus ring |
| `btn-ghost` | Transparent button — text only, hover bg, focus ring |
| `card` | Card container — bg, border, radius, shadow |
| `badge` | Pill badge — padding, full radius (`--fn-radius-full`), font size |
| `badge-trial` / `badge-active` / `badge-expired` | Status badge variants |

All button classes set `:focus-visible { outline: 2px solid var(--fn-primary); outline-offset: 2px; }` for keyboard accessibility (`web/design-system/components.css`). `globals.css` also applies a global 2px `:focus-visible` outline.

---

## Brand mark

Three Frames shows three increasingly tilted outlines with a pivot dot at the foot of each. The site pairs the outlined mark in `web/public/logo.svg` with the FlashNote wordmark. Use ink on light surfaces and pale green (`#D2EDAA`) on dark surfaces.

Browser and home screen icons fill the frames and omit the pivot dots for legibility. The PNG and ICO files in `web/public/` use pale green frames on the forest tile. The landing page uses `web/public/share.png` for link previews.

Transactional emails use a live-text wordmark, paper surfaces, eucalyptus actions, and dark supporting text. The brand and action remain readable with images blocked.

### Landing page example

`web/src/components/landing/HeroNoteDemo.tsx` turns the frames into a leg that visitors bend by dragging or with the slider, and the example note follows. The note text is a template, not AI output. White marks the last measurement and pale green the range gained since.

three.js draws it, loaded only when the example is on screen. Keep three.js off signed-in pages. The still artwork (`Movement.tsx`) shows until the leg loads and in browsers without WebGL 2. With reduced motion, the leg moves only as far as the visitor moves it. Build shapes in code: the CSP in `web/src/proxy.ts` blocks WebAssembly decoders and `blob:` fetches, which many 3D model loaders need.

## Design Principles

1. **Solid colors.** Use flat fills for the wordmark, links, and actions. The primary button uses eucalyptus (`#17614F`) with white text.
2. **Paper and ink.** Use paper (`#F8F8F2`) for page surfaces, ink (`#17372F`) for main text, and forest (`#123B32`) for the sidebar.
3. **SOAP accents.** Use the section tokens for Subjective, Objective, Assessment, and Plan.
4. **Contrast.** Verify foreground and background pairs against WCAG AA, including muted text and interactive states.
