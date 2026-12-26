# FlashNote Design System — Paper, Ink, and Eucalyptus

Reference for visual design tokens, typography, and principles. The live source of truth is the code: `web/design-system/design-tokens-teal.css` (tokens), `web/design-system/components.css` (component classes), `web/design-system/tailwind-preset-teal.js` (Tailwind utilities), and `web/src/app/globals.css` (imports them and sets global focus and print styles).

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

| Token | Size | Usage |
|-------|------|-------|
| `--fn-text-2xs` | 11px | Uppercase labels |
| `--fn-text-xs` | 12px | Helper text |
| `--fn-text-sm` | 13px | Body small |
| `--fn-text-base` | 14px | Body text, inputs |
| `--fn-text-lg` | 18px | Logo |
| `--fn-text-xl` | 20px | Page titles |
| `--fn-text-2xl` | 24px | Note titles |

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

| Token | Value | Usage |
|-------|-------|-------|
| `--fn-radius-sm` | 6px | Small elements |
| `--fn-radius-base` | 8px | Default (buttons, inputs) |
| `--fn-radius-lg` | 12px | Cards, panels |
| `--fn-radius-xl` | 16px | Large containers |
| `--fn-radius-badge` | 20px | Badges, pills |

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
| `--fn-sidebar-width` | 240px | Sidebar |
| `--fn-context-panel-width` | 340px | Right context panel (token and `w-fn-context-panel` utility are defined; no component currently uses them) |
| `--fn-content-max-width` | 860px | Centered content (note result) |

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

## Design Principles

1. **Solid colors.** Use flat fills for the wordmark, links, and actions. The primary button uses eucalyptus (`#17614F`) with white text.
2. **Paper and ink.** Use paper (`#F8F8F2`) for page surfaces, ink (`#17372F`) for main text, and forest (`#123B32`) for the sidebar.
3. **SOAP accents.** Use the section tokens for Subjective, Objective, Assessment, and Plan.
4. **Contrast.** Verify foreground and background pairs against WCAG AA, including muted text and interactive states.
