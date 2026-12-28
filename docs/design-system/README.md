# Shared design system

`landing/design-system/system.css` is the shared CSS source for the Astro landing and the Next.js portfolio and admin. Opt in by putting `data-ds="surface-name"` on an existing wrapper and applying recipes to elements in that scope. The attribute supplies inherited tokens; it does not repaint the wrapper or replace the app's global styles. Recipes are ordinary CSS classes, so use them inside a scope that supplies the tokens.

## Tokens

All names below have the `--ds-` prefix.

| Group | Tokens |
| --- | --- |
| Surfaces | `page`, `panel`, `raised` |
| Text and borders | `text`, `muted`, `line`, `control-line`, `focus` |
| Primary action | `primary`, `primary-hover`, `on-primary` |
| Status foreground and fill | `info` / `info-fill`, `success` / `success-fill`, `danger` / `danger-fill` |
| Font stacks | `sans` (Geist), `mono` (Geist Mono), `rubik` |
| Language-dependent typography | `font`, `label-font`, `label-tracking`, `label-case`, `leading`, `display-tracking` |
| Type sizes | `type-xs` 0.75rem, `type-sm` 0.875rem, `type-body` 1rem, `type-title` 1.25rem, `type-metric` 2.25rem |
| Spacing | `space-1` through `space-6`: 0.25rem through 1.5rem in 0.25rem steps |
| Corners | `radius` 0.5rem, `card-radius` 0.75rem, `pill` 999px |

The default palette is dark. `:root[data-theme="light"]` swaps the theme-dependent surface, text, border, focus and status values on opt-in scopes except `data-ds="landing"`, which stays dark. The primary-action colors are the same in both themes.

## Recipes

| Classes | Use |
| --- | --- |
| `ds-copy`, `ds-title` | Locale-aware font and body line height, or font and display tracking, respectively. Neither sets the type size; select a type token or utility where needed. |
| `ds-label` | Muted label with locale-aware font, tracking and casing. |
| `ds-card` | Panel fill, border, radius and foreground. Layout, padding, shadows and interaction effects belong to the surface. |
| `ds-button` + `ds-button--primary` or `ds-button--secondary` | Shared button/link sizing (2.75rem minimum block size), padding and typography, with variant colors and hover. Use a real button for actions and an anchor for navigation. The base class can also take a local skin, as the Astro vote button does. |
| `ds-input` + optional `ds-input--line` | Full-inline-width real form controls with a 2.75rem minimum block size. The line variant is transparent with only a block-end border. |
| `ds-badge` | Pill using label typography. `data-status="sent"`, `"approved"`, or `"rejected"` selects the info, success, or danger palette. Draft and unrecognized values use the default neutral style. |
| `ds-focus` | Opt a focusable element into the shared `:focus-visible` outline. Buttons and inputs already include it. An intentional local focus treatment can take precedence. |

Button and input recipes include native disabled styling. They do not introduce event handlers, validation, state, or motion choreography.

## English, Hebrew and bidi

Set the real document or subtree `lang` and `dir`; the recipes read inherited language via `:lang()` and do not set direction. English (`en`, usually `ltr`) uses Geist for copy and display, Geist Mono for labels, uppercase with `0.04em` tracking for labels, `-0.02em` display tracking and `1.5` body leading. Hebrew (`he`, usually `rtl`) uses Rubik for both copy and labels, no uppercase transform, normal tracking and `1.6` body leading. The font stacks accept the Next font variables and fall back to the named variable families used by Astro. Legacy display and terminal treatments can keep their own fonts.

Use `text-align: start`, inline/block sizing, and logical padding, borders and insets rather than left/right assumptions. Isolate genuinely LTR content (e.g. email input with `dir="ltr"` and the existing bidi isolation helper, or `<bdi dir="ltr">` for inline content); do not flip an entire translated row just to display an identifier. Direction and language are distinct: an LTR identifier in a Hebrew UI does not by itself change `lang`.

## Imports and deploy boundaries

- **Astro** — `landing/src/styles/global.css` imports `../../design-system/system.css`. Keep the shared source under `landing/`: Cloudflare's build root is `landing`, and the `landing/**` build watch include covers changes to the shared CSS as well as Astro sources.
- **Next.js** — `app/globals.css` imports `../landing/design-system/system.css` after `@import "tailwindcss"`. Vercel builds from the repo root; `.vercelignore` excludes the rest of `landing/` but explicitly includes the shared stylesheet and reopens its parent directory so the relative import resolves without shipping the Astro app.
- **Cascade** — Tailwind establishes `theme`, `base`, `components`, then `utilities`. Shared tokens live in `base`, and recipes in `components`, so local Tailwind utilities can override them. In Astro, unlayered scoped and global rules take precedence over the shared layers; keep World, animation and interaction overrides local and avoid competing base paints on adopted elements.

## Adoption and compatibility

- **Astro landing:** `data-ds="landing"` on the existing `<main>` supplies the dark palette and `ds-copy`; destination links use `ds-card` and `ds-focus`. Layout, legacy focus ring, reveal/deck states, active World styling, ink, terminal and chat effects stay local. The existing cast control uses `ds-button`; its World accent, hover, disabled treatment and motion stay local. The vote toggle and version options keep their own styles; vote handling and API are unchanged.
- **Next.js portfolio:** The Practice skill cards use `ds-card` within `data-ds="practice"`, retaining their reveal and spotlight behavior. Dossier opts in on the actual form: name/email use the line variant, message uses the boxed input, and send uses the secondary button. Terminal chrome, prompts, typography accents and state transitions remain local. Hero and other legacy art are not migrated.
- **Next.js admin:** The login card and Google submit use `ds-card` and the secondary button under a card-only scope. Auth actions, redirect and access rules are unchanged. The dashboard opts in on its content wrapper for metric/recent-quote cards, metric labels and values, and the New Quote and New Client links. `QuoteStatusBadge` carries its own `data-ds`, so the dashboard, the quotes list and the client page share one badge. Quote editing and PDF rendering keep their legacy styles.
