# Design system: HIG split view

Chosen 2026-12-13 by the owner from draft `search/hig-split` v2. Every later screen uses only what is written here. The choice covers the visual system and layout; it does not approve implementation.

## Layout (Apple HIG split view)

- Window = sidebar (256px, leading) + content + optional inspector (272px, trailing). Panes are separated by 1px `--border` hairlines; no floating glass. HIG: split views `p_9d911e3c627cbfe9c7c0`, `p_873741fd1fb1806ab7f1`.
- Toolbar 52px over content and inspector: leading = sidebar toggle + view title; center = the view's main control (search field, picker, tabs); trailing = primary action, then the inspector toggle. HIG toolbar groupings `p_c95dab52a590cd22df91`.
- The current selection stays highlighted in every pane that leads to the detail (`--accent` background, `--accent-foreground` text). HIG `p_dd84cc19905e24622983`.
- Inspector holds options and metadata for what the content shows; it can be hidden from the toolbar and with a shortcut.
- The search benchmark sits below Graph weight in the inspector, or in Search options when the inspector is hidden. It labels the completed search mode and shows durations with units and a passage count, without using color to convey values (apple@unknown `p_1d949f92167a3f6209c5`).
- Sidebar: app mark + version, views with ⌥1–6 hints, Sources with disclosure groups and counts, + New source, footer with avatar, login, role and an account menu (Account, Appearance Light/Dark/System, Sign out).
- A source group's disclosure still expands its rows. Its visible actions menu has **View group** for all approved users; the selected heading stays highlighted while the group overview is open. The overview keeps the existing split view, lists every member as a navigable source row, and shows prepared coverage plus **Search this group**. The summary card keeps a saved description visible during regeneration, labels progress and errors in place, and tells administrators what is sent to the configured provider before they choose to generate. HIG: split views and selection (apple@unknown `p_9d911e3c627cbfe9c7c0`, `p_dd84cc19905e24622983`), action labels (`p_86f7f7a9d65633cc4ba3`), progress (`p_c4a54ef95d2b87db657c`).

## Components (shadcn-svelte)

Sidebar, Button (primary, outline, danger, icon), Input, Textarea, Select, Popover, DropdownMenu, Dialog, Sheet (New source), Tabs and segmented radio groups, Badge, Alert, Table, Switch, Slider, Progress, Tooltip, Separator. Icons: lucide (`@lucide/svelte`), 16px, stroke 1.75.

- One filled primary button per area; everything else outline. Destructive actions use the danger outline and confirm in a Dialog.
- Account keeps MCP keys and REST API tokens in separate cards with their own destination and usage instructions. Reveal a new credential only in its creation dialog, with a Copy button and a warning that it cannot be shown again. Name the credential and the immediate consequence in the revoke confirmation, with Revoke and Cancel (HIG Alerts, apple@unknown `p_7422f051123a643b9805`).
- Menus and popovers close on Escape and outside click; choosing an option updates the trigger's label.
- Form fields (HIG Entering data, apple@unknown p_06754a0d65439469f288 and p_4d1cc41f367b8ec77041): every field has a persistent visible label, a hint below it that stays while typing, and an inline error in the hint's place (red, `role="alert"`, linked by `aria-describedby`). Fields of one group share a width and align. An optional override field is blank to inherit, with "Global default" as placeholder and the inherited value in the hint; 0 is spelled out as "No limit" wherever a limit is shown.

## Tokens

shadcn token names, oklch. Light / dark:

| Token | Light | Dark |
| --- | --- | --- |
| background | oklch(1 0 0) | oklch(0.17 0.005 286) |
| foreground | oklch(0.21 0.006 286) | oklch(0.96 0 0) |
| muted | oklch(0.967 0.001 286) | oklch(0.25 0.006 286) |
| muted-foreground | oklch(0.5 0.014 286) | oklch(0.72 0.01 286) |
| border / input | oklch(0.92 0.004 286) | oklch(1 0 0 / 11%) / 14% |
| ring | oklch(0.55 0.19 255) | oklch(0.68 0.15 255) |
| primary (system blue) | oklch(0.52 0.19 255) | oklch(0.6 0.18 255) |
| primary-foreground | oklch(0.985 0 0) | oklch(0.985 0 0) |
| accent (selection) | oklch(0.955 0.02 255) | oklch(0.3 0.06 255) |
| accent-foreground | oklch(0.38 0.15 255) | oklch(0.86 0.07 255) |
| sidebar | oklch(0.975 0.002 286) | oklch(0.2 0.006 286) |
| card | oklch(1 0 0) | oklch(0.21 0.006 286) |
| code | oklch(0.982 0.002 286) | oklch(0.155 0.004 286) |
| ok | oklch(0.52 0.14 150) | oklch(0.76 0.15 150) |
| warn | oklch(0.55 0.15 55) | oklch(0.8 0.13 70) |
| bad | oklch(0.53 0.2 27) | oklch(0.72 0.17 25) |
| busy | oklch(0.52 0.19 255) | oklch(0.72 0.14 255) |
| node-concept / document / code | oklch(0.6 0.105 192) / oklch(0.63 0.135 64) / oklch(0.5 0.165 355) | oklch(0.8 0.105 186) / oklch(0.82 0.12 76) / oklch(0.66 0.16 350) |
| graph-canvas | oklch(0.985 0.002 286) | oklch(0.165 0.005 286) |
| graph-edge (used at 17% / 20% alpha) | oklch(0.21 0.006 286) | oklch(0.96 0 0) |

Graph (from hig-split v11; the product renderer `src/web/lib/graph-renderer.ts` still has the old blue, indigo and magenta `--hig-node-*` values and the look below until it adopts them):

- The graph stays 3D: the orbit camera, flights, held-key flying, opt-in auto-rotate and reduced motion of `graph-renderer.ts` and `graph-camera.ts` are kept. Drag turns, Shift or right drag pans, the wheel and pinch zoom at the pointer.
- Layout: the same seeded 3D force layout, with groups held together: each member is pulled to its group's centroid, a node without a group to the group most of its neighbours are in, and members repel each other less. A highlighted group reads as one compact cluster.
- Node types are teal (concept, circle), amber (document, rounded square) and berry (code, diamond). No blue: blue stays the accent, so selection reads as selection. Contrast on the canvas, light: 3.58:1, 3.47:1, 6.31:1; dark: 10.8:1, 10.9:1, 5.7:1 (3:1 is the minimum for a graphical object). The three stay apart under simulated protanopia, deuteranopia and tritanopia (OKLab distance 9 or more; concept and code are closest under deuteranopia), and the shape carries the type as well.
- Node size is `1.15 + 0.78·√links` in the renderer's units, divided by the distance to the camera.
- Depth: colour moves towards the canvas from just behind the camera target to well past the far side of the graph (up to 60% light, 55% dark); edges keep at least about two thirds of their alpha, so far structure fades but stays visible. Nodes are drawn back to front, and the lit neighbourhood last, nearest hop on top.
- Filled nodes get a light from the upper left and a darker rim of about one pixel, so they read as solids; dimmed nodes go flat.
- Edges are 1px ink at low alpha. Hover and selection reach 3 links out: hop 1 at full strength with accent links, hop 2 mixed 42% into the canvas with half-accent links at 0.42 alpha, hop 3 mixed 66% with faint links at 0.2; everything beyond is mixed 86% into the canvas, not made transparent.
- No grounding passage: a hollow node, a pale fill of the type colour inside a stroke of it. Not just transparency.
- Selection: an accent ring that closes in on the node in 260 ms. Group highlight: members keep full colour with a thin accent ring, the rest dims.
- Labels are pills (card background, hairline border, 6px radius, 12px Geist 500), placed greedily on the first free side, never over the legend, zoom controls or tooltip. With nothing selected, a node's claim is its links times its projected size, so hubs and whatever is near the camera are named; far labels fade a little. Hover shows one pill tooltip with the type glyph and link count; around a hover or selection, labels go to hop 1 first, then hop 2, and hop 2 labels step back a little.
- Motion: flights take 480 ms, button zooms 180 ms, an orbit flick keeps turning with a 320 ms decay; any input cancels them, and reduced motion makes each a jump. The canvas is flat; no gradients, glows or grid.

- Blue is the only hue besides status colours: primary button, focus ring, links, current selection.
- Status: ok = ready, warn = stale / last update stopped / weak match, bad = failed, busy = preparing. Always a dot or icon plus a word, never colour alone.

## Type

- Geist (text) and Geist Mono (ids, passage ids, lines, counts, tokens, code, agent text).
- Both are the variable woff2 files from the `geist` npm package (exact version in package.json), served by the server at `/fonts/geist.woff2` and `/fonts/geist-mono.woff2` with `font-display: swap`, so the CSP keeps `font-src 'self'`. The system stack (SF Pro, SF Mono, Menlo) is the fallback while they load. Weights in use: 400, 500, 600.
- Body 14px / 1.45; secondary 13px; meta and kbd 12px (minimum). View title 15px semibold in the toolbar; page heading 20px semibold.
- Sentence case for labels.

## Shape and spacing

- Radius: 8px controls, 10px menus and cards, 12px panels.
- Spacing scale 4, 8, 12, 16, 24, 32.
- Controls 32px tall (search field 36px); sidebar rows 32px, source rows 44px.
- Menus: card background, 1px border, shadow 0 8px 24px oklch(0 0 0 / 14%).

## Motion and access

- No decorative motion. Allowed: the preparing dot pulses; the sidebar slides when shown or hidden (width 256 to 0 in 240 ms, `cubic-bezier(.32,.72,0,1)`, content fades and moves 12px). Both are off under `prefers-reduced-motion`.
- Visible 2px ring focus; icon-only buttons have `aria-label`; text 4.5:1 in both themes.
