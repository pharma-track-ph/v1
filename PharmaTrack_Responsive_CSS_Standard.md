# PharmaTrack — Responsive Layout Standard

**Purpose of this document:** the POS page (`pos.html`/`pos.css`) went through many rounds of layout bugs — content scrolling behind fixed elements, cart panels overlapping the JotForm widget, mobile pages scrolling as a whole instead of just one region. Every one of those bugs traced back to the same handful of causes. This document extracts the patterns that actually fixed them, so any future responsive page in this project (Inventory, Reports, Dashboard, etc.) can start from a working approach instead of re-discovering these the hard way.

Add this file to the Project's Context section (the `+` button) alongside the handoff summary, so any future chat can reference it when building or fixing a responsive layout.

*Update 2026-12-05: the POS product grid has since been removed (search-only entry, redesigned checkout card). Examples below that mention `.product-grid` describe the original problem and still apply to any scrolling region; in the current POS the scrolling region is the cart list inside `.checkout-card`. Patterns 9 to 12 were added after the UI/UX pass.*

---

## The core principle: confine the page, scroll only what needs to scroll

Most of the POS page's bugs came from the opposite approach: letting the whole page scroll naturally, and using `position:fixed` on the toolbar and cart to keep them visually in place on top of that scrolling content. That approach *works*, but every fixed element then has to manually reserve matching space elsewhere (padding-top under a fixed header, padding-bottom above a fixed cart bar) — and every one of those reservations can drift out of sync, which is exactly what kept happening.

**The fix that actually held up:** give the page a fixed height equal to the viewport (minus the app header), clip everything to that height with `overflow:hidden`, and make only the ONE region that should scroll (the product grid) do so internally via `flex:1; overflow-y:auto`. Nothing else needs a fixed position, a reserved-space calculation, or an opaque background to hide scrolled content peeking through — there's no scrolled content to peek through, because nothing outside the product grid scrolls at all.

Use this as the default approach for any new page with a "toolbar + scrollable list" or "sidebar + scrollable list" shape, on both desktop and mobile — don't reach for `position:fixed` + page scroll unless there's a specific reason internal scrolling won't work for that layout.

---

## Pattern 1: The ancestor safety net

Getting the internal flex/grid height math exactly right is fiddly. Instead of relying on it being pixel-perfect, hard-cap *every level* of the ancestor chain at the viewport height with `overflow:hidden`:

```css
body.pos-page {
    height:   100dvh;
    overflow: hidden;
}
body.pos-page .app-container {
    height:   100dvh;
    overflow: hidden;
}
body.pos-page .main-wrapper {
    height:     100dvh;
    min-height: 0;
    overflow:   hidden;
}
```

Even if something inside is slightly taller than it should be, it physically cannot produce a page-level scrollbar once every ancestor is capped like this — the overflow just gets clipped instead. Scope this to the specific page (`body.pos-page`, added only on that page's `<body>`) so it never affects other pages that might genuinely want to scroll normally.

**This needs to apply at every width**, mobile included — the first mobile attempt only added this at `min-width:901px` because mobile was still using the position:fixed/page-scroll approach at the time, and that mismatch let the whole mobile page scroll even after the internal flex math was otherwise correct.

## Pattern 2: `min-height: 0` (and `min-width: 0`) on every link in the chain

This is the single most common cause of "I set a height/overflow but it's being ignored" bugs in this codebase.

Flex and grid items default to `min-height: auto` (and `min-width: auto` in a row direction), which really means *"never shrink below my content's natural size, no matter what height I was given."* If a flex/grid item's content wants to be taller than its box, the box will silently grow to fit it — even if you set an explicit `height` — unless you override that default with `min-height: 0`.

This has to be set on **every** flex/grid container between the fixed-height ancestor and the actual scrollable element, not just the outermost one:

```css
.pos-fixed-height { min-height: 0; /* ... */ }
#pos-layout        { min-height: 0; /* ... */ }
.pos-left           { min-height: 0; overflow: hidden; }
.product-grid        { min-height: 0; overflow-y: auto; flex: 1; }
```

Miss it on any single link in that chain and the whole thing breaks again, in a way that's easy to mistake for a different bug. When a new fixed-height/scrollable region isn't behaving, check this first before touching anything else.

## Pattern 3: `dvh`, not `vh`, wherever viewport height matters

`100vh` on mobile browsers is calculated as if the address bar isn't on screen (the larger of the two possible values). When the address bar *is* showing — which is most of the time — the page becomes genuinely taller than what's visible, and the browser lets you scroll that extra bit into view. That small scroll is enough to drag fixed-positioned elements and "confined" regions along with it, which is exactly what caused the mobile toolbar to disappear on scroll here.

`100dvh` (dynamic viewport height) tracks the *actually visible* viewport and updates live as the address bar shows/hides. Use `dvh` instead of `vh` for any full-height or "fill the remaining screen" calculation, on both mobile and desktop (it's a safe, equivalent substitute on desktop too — there's no reason to keep `vh` anywhere once `dvh` is in use elsewhere on the same page).

## Pattern 4: CSS Grid areas when one panel needs to span rows another element owns

The cart panel needed to occupy the same vertical space as the toolbar *and* the product grid combined, not just sit next to the product grid. A nested grid item can't span the rows of its own *outer* grid — so the fix was restructuring so the toolbar, product grid, and cart are all *siblings* in one grid, using named areas:

```css
.pos-fixed-height {
    display: grid;
    grid-template-columns: 1fr var(--cart-width);
    grid-template-rows: auto 1fr;
    grid-template-areas:
        "top  cart"
        "grid cart";
}
#pos-fixed-top { grid-area: top; }
#pos-layout    { grid-area: grid; }
.pos-right     { grid-area: cart; } /* automatically spans both rows */
```

If a future page needs a sidebar/panel that should span multiple stacked sections next to it, reach for this pattern rather than nesting grids — lift the panel out to be a direct sibling of everything it needs to span.

## Pattern 5: Container queries for a component that should respond to its own space

The toolbar and cart panel each reflow their internal layout (stacking buttons, wrapping text) based on *their own* rendered width, not the page's viewport width — because the same component can end up narrower or wider depending on what's next to it (e.g. the cart column is narrower on a medium laptop than on a wide desktop monitor, per the `--cart-width` override at `901px–1300px`).

```css
.pos-fixed-top { container-type: inline-size; container-name: fixed-top; }

@container fixed-top (max-width: 720px) {
    .register-strip { flex-direction: column; }
}
```

Use container queries (not another viewport media query) whenever the thing that should trigger a reflow is "this component got narrower," not "the page got narrower" — they're different conditions and only container queries track the former correctly.

## Pattern 6: Override with specificity, don't fight a global media query

`global.css` stacks `.form-row` to a single column at `max-width:768px`, which is the right call for most forms but cost the cart real estate it couldn't spare. Rather than duplicating that media query and arguing with it, a single more-specific selector settles it at every width with no media query needed:

```css
.payment-section .form-row {
    grid-template-columns: 1fr 1fr;
}
```

This is the general move whenever a shared/global utility class's responsive behavior doesn't fit one specific spot: add a scoped, more-specific override in the page's own stylesheet rather than editing the global rule (which other, unrelated forms elsewhere may depend on) or re-declaring the same media query.

## Pattern 7: Prefer a fixed value over a runtime-measured one, unless the thing genuinely varies

Two different problems in this page needed "leave room for another element," and they needed *opposite* solutions:

- **The toolbar's height** genuinely varies (it can wrap to a second line depending on content), so measuring it live with a `ResizeObserver` and writing the result into a CSS variable was the right call *while mobile still needed that number*.
- **The JotForm bubble's size** doesn't change — it's a fixed-size third-party widget. Measuring it at runtime added fragility instead of removing it (the widget mounts asynchronously, and if the wrong wrapper element gets measured — e.g. a zero-size shadow-DOM mount point instead of the actual visible bubble — the measurement silently returns nothing useful, and the bug just re-appears with no obvious cause). A plain, reasoned static value in `:root` was simpler and more reliable:

```css
:root {
    --jotform-size:   70px;
    --jotform-margin: 24px;
}
```

**Default to a fixed CSS variable first.** Only add a `ResizeObserver`/JS-measurement layer when the value truly changes at runtime (wrapping text, user-resizable content, etc.) — and when you do, always guard against measuring a zero-size or not-yet-rendered element before trusting the result.

## Pattern 8: CSS custom properties as the single source of truth

Every repeated or related number lives in `:root` once, and everything else references it with `var()` — cart width, gap sizes, the JotForm size/margin pair, the mobile peek-bar height. A design change (or a correction, like the JotForm size turning out to be slightly off) becomes a one-line edit instead of a hunt through the whole file for every place a number was hand-typed.

## Pattern 9: One shared breakpoint, written as a literal, plus a variable for scripts

CSS custom properties cannot be used inside `@media` or `@container` conditions, so `var(--bp-mobile)` in a media query silently does nothing. The project's one mobile breakpoint is therefore written as the **literal `900px` in every media query** (`@media (max-width: 900px)` and `@media (min-width: 901px)`), and `--bp-mobile: 900px` is declared once in `:root` for scripts to read. Change all of them together. Do not introduce a second breakpoint number for the sidebar, the POS or any other page.

## Pattern 10: Collapsible sidebar with a hamburger

The sidebar is a drawer at 900px and narrower: the hamburger button (`.btn-menu-toggle`) opens it, the page behind does not scroll, and `Nav.initSidebarToggle` in `main.js` wires it. On desktop the sidebar can collapse to a rail (`--sidebar-collapsed`) with `--sidebar-width` for the open state. Rules that keep it safe:

- The drawer uses `position:fixed` only inside the `max-width:900px` block. Do not add a new `position:fixed` for desktop.
- Sidebar widths, header height and the collapsed rail width live in `:root` variables, so margins on `.main-wrapper` and the sidebar change together.
- The hamburger and every sidebar link need the shared focus ring and a 40px touch target (Pattern 11).

## Pattern 11: Shared design tokens, focus ring and touch targets

The tokens live in `:root` in `global.css`; pages use them instead of their own numbers:

```css
:root {
    --space-1: 4px;  --space-2: 8px;  --space-3: 12px;  --space-4: 16px;  --space-5: 24px;
    --text-sm: 0.875rem;
    --tap-min: 40px;
    --focus-ring: #0d6efd;
    --placeholder: #6c757d;
    --badge-success-text: #0f5132;  --badge-danger-text: #842029;
    --badge-muted-text:   #495057;  --badge-info-text:   #055160;
}
```

- **Focus ring:** one global rule, written with `:where()` so it has zero specificity and a component's own ring still wins:
  `:where(a, button, input, select, textarea, summary, [tabindex]):focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }`
- **Touch targets:** inside `@media (pointer: coarse)`, controls that staff tap most get `min-height: var(--tap-min)`. `min-height` only grows a control and never shrinks it.
- **Text colors that need 4.5:1 contrast** (badges, placeholders, sidebar labels) are variables, so dark mode can override them in one place (`body.dark-mode { ... }`).
- **Shared messages:** use `.state-msg` for loading and empty text instead of inline styles.
- **Table text** is at least `var(--text-sm)` at 900px and narrower.

## Pattern 12: Check the exact string before editing wording, and keep type-CONFIRM exact

Display text changes are safe only when no code matches on the string. Before changing a button label or title, search the files for comparisons such as `textContent === '...'` or `.includes('...')` (one example: a button compared against `'Syncing...'` had to be changed together with its label, and the POS manager-approval retry checks the server's text for `credentials`, so server messages are never reworded). If a label is set in one place and reset in another (for example a submit button that returns to its label after saving), change both places. The typed word in the type-CONFIRM dialog is `CONFIRM` and stays exact.

---

## Anti-pattern to avoid: an opaque background masking a scroll-through bug

The mobile toolbar originally needed its own background/shadow/border-radius *specifically* so the scrolling product grid wouldn't visibly show through behind it. That need went away entirely once the page was properly confined (Pattern 1) so nothing scrolls behind the toolbar in the first place. If a fixed/overlay element seems to need an opaque background just to hide content peeking through it, treat that as a signal the real fix is proper `overflow:hidden` confinement somewhere in the ancestor chain — not a reason to add decoration.

## A debugging checklist for "something overlaps / scrolls wrong"

When a layout bug like this comes up again:

1. Open DevTools, select the specific elements involved, and read the **Computed** tab (not Styles — Styles shows declared values, Computed shows what actually got resolved after the cascade).
2. Work the math backward: content's actual required height vs. the box's actual available height. Don't guess a new CSS value and try it — get the real numbers first, then compute what SHOULD be happening and compare.
3. Check Pattern 2 (`min-height:0`) on every flex/grid container between the fixed-height ancestor and the problem element.
4. Check whether `vh` should be `dvh` if this is mobile.
5. Check Pattern 1 — is the ancestor safety net actually scoped to include the width/breakpoint you're testing?

## Known tooling gotcha

Exact-match text edits (`str_replace`/`edit_file`) reliably fail to match text containing em-dashes (—) or box-drawing characters (─, ═) in comments, even when the text looks identical in a manual read. When editing a file that has these characters nearby, either avoid spanning them in the matched text, or rewrite the whole file directly rather than trying to match around them. New comments added going forward should stick to plain ASCII (`--` instead of `—`) to avoid this entirely on the next edit.

## Known inconsistency worth resolving eventually

`pos.css`'s mobile breakpoint is `900px`, but `global.css`'s sidebar collapse breakpoint is `768px`. Between 769px–900px, `pos.css` currently applies its "mobile" single-column layout while the sidebar is still taking up its full `260px` margin from `global.css`. This didn't come up during this round of fixes, but it's a latent inconsistency — worth aligning both to the same breakpoint value (probably one shared CSS variable) the next time either file is touched.

*Update 2026-12-05: aligned. The shared breakpoint is the literal `900px` in every media query, with `--bp-mobile: 900px` in `:root` for scripts (Pattern 9). A CSS variable cannot be used inside a media query, which is why the literal is repeated.*
