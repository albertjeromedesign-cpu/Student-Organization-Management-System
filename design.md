# CSPC ORBIT --- Design Reference Inspired by React Bits

> **Purpose:** Use the layout, spacing, component organization, and
> visual hierarchy of React Bits as inspiration while preserving CSPC
> ORBIT's own blue-and-white identity.
>
> **Reference website:** https://reactbits.dev/
>
> **Important:** This is an independent design guide, not an official
> React Bits specification. Exact CSS values and complete theme tokens
> have not been verified from React Bits source code. Dimensions and
> colors marked as suggested values should be checked against the live
> reference and the existing CSPC ORBIT codebase.

------------------------------------------------------------------------

## 1. Design Direction

CSPC ORBIT should combine the content-first, component-focused layout
patterns seen on React Bits with a clean academic platform identity.

### Principles

-   **CSPC ORBIT branding first:** Keep blue as the primary brand color.
-   **Neutral foundation:** Use white and light gray for most
    backgrounds and surfaces.
-   **Clear hierarchy:** Make headings, navigation, page controls, and
    content easy to distinguish.
-   **Rounded, restrained components:** Use consistent corner radii and
    subtle borders instead of excessive decoration.
-   **Consistent spacing:** Align outer margins, sidebar, content area,
    cards, and controls to a shared spacing system.
-   **Functional UI:** Search, filters, buttons, tabs, and navigation
    must work; do not implement visual-only controls.
-   **No generic AI styling:** Avoid random gradients, one-sided
    decorative borders, excessive shadows, unnecessary icons, and
    inconsistent card shapes.

## 2. Color System

Use CSPC ORBIT's blue-and-white palette, with yellow as a secondary
accent. React Bits' violet/pink colors may inspire selected expressive
visuals, but they should **not replace CSPC ORBIT blue** as the primary
color.

The values below are suggested starting points. If CSPC ORBIT already
defines brand colors in CSS variables or shared styles, reuse those
existing values instead of creating conflicting tokens.

| Token | Light mode | Dark mode |
| --- | --- | --- |
| Primary / interactive blue | `#2457C5` | `#60A5FA` |
| Secondary yellow | `#EAB308` | `#FACC15` |
| Accent yellow | `#FACC15` | `#FDE047` |
| Selected / soft blue | `#EAF1FF` | `#172554` |
| Page background | `#FFFFFF` | `#09090B` |
| Surface | `#FFFFFF` | `#18181B` |
| Primary text | `#17171B` | `#FAFAFA` |
| Border | `#E7E7EB` | `#303036` |

Keep the remaining neutral, status, and supporting colors from the
existing palette. Dark mode retains the React Bits-inspired near-black
background and surface while using CSPC blue for interactions and yellow
for secondary accents.

### Color usage rules

-   Primary buttons, active navigation states, important links, and
    selected controls use CSPC ORBIT blue.
-   Use light blue for selected backgrounds, badges, and subtle
    highlights.
-   Use neutral gray for dividers, borders, helper text, and secondary
    surfaces.
-   Keep any existing violet or pink decorative effects optional and
    restrained; do not use them for primary interaction states.
-   Do not use violet/pink as a competing primary color across the whole
    application.
-   Do not tint every icon, border, or card blue. Maintain a mostly
    neutral interface.
-   Status colors must communicate consistent meanings and must not be
    the only way status is conveyed.
-   Check text/background contrast before finalizing the palette.

## 3. Page Layout

### Desktop structure

Use a clear application shell with: 1. Top navigation/header. 2. Inset
left sidebar where the current page uses one. 3. Main content area that
occupies the remaining available width. 4. Optional supporting rail only
on pages that actually need it.

Do not add a right rail to pages that do not already need one. Do not
add new navigation groups or features just to imitate the reference.

### Spacing tokens

Suggested values; align with existing project conventions when
available.

``` css
:root {
  --header-height: 68px;
  --page-gutter: 18px;
  --layout-gap: 24px;
  --content-max-width: 1600px;
  --sidebar-width: 292px;
}
```

### Layout rules

-   Keep a consistent outer margin between the application shell and
    viewport edges.
-   Keep the gap between sidebar and main content consistent.
-   Align page headings, toolbars, and content grids to the same content
    edge.
-   Let the main content consume the remaining available width.
-   Avoid hard-coded offsets that only work at one screen size.
-   Prevent horizontal overflow and clipped content.
-   Do not change global page structure when the task concerns only one
    component.

## 4. Navbar

### Appearance

-   Use a white or existing CSPC ORBIT header surface.
-   Separate the header from the page with a subtle, complete bottom
    divider if a divider is needed.
-   Keep brand, navigation links, and action controls vertically
    aligned.
-   Use blue for the primary action, with white text.
-   Keep secondary controls neutral.
-   Use consistent control heights and spacing.

### Behavior

-   Prevent the organization profile image, logo, and navigation labels
    from overlapping.
-   Do not let active navigation backgrounds cover organization profile
    images.
-   At narrow widths, adapt or collapse navigation rather than forcing
    horizontal overflow.
-   Preserve existing routes, actions, and permissions.
-   Provide visible keyboard focus and accessible names for icon-only
    buttons.

## 5. Sidebar

### Appearance

-   Use a white surface, subtle full outline, and consistent rounded
    corners.
-   Keep the sidebar inset from the viewport edges; do not attach it
    directly to the browser edge when the page design uses inset panels.
-   Use compact, consistent internal padding.
-   Use restrained active-state styling, such as a light-blue or neutral
    filled background.
-   Keep navigation text readable and secondary labels muted.
-   Use the project's existing icon library and consistent icon sizes.
-   Do not use isolated left-only, right-only, top-only, or bottom-only
    decorative borders.

### Height and scrolling

-   The sidebar should extend through the available vertical space of
    its intended content area, not stop at half the viewport.
-   Calculate its height from the actual header and page gutters, or let
    a correctly sized parent grid/flex layout determine its height.
-   Avoid `height: 50%` and percentage heights whose parent has no
    explicit height.
-   Use independent scrolling for long sidebar content.
-   Ensure the sidebar does not extend beyond the viewport
    unnecessarily.
-   Do not switch an existing sidebar to `fixed` or `sticky` without
    inspecting the current layout and preserving expected behavior.

Example pattern for an inset sidebar beneath a fixed-height header:

``` css
:root {
  --header-height: 68px;
  --page-gutter: 18px;
  --sidebar-width: 292px;
}

.sidebar {
  width: var(--sidebar-width);
  min-width: 0;
  height: calc(100dvh - var(--header-height) - (2 * var(--page-gutter)));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--color-border);
  border-radius: 20px;
  background: var(--color-surface);
}

.sidebar__scroll-area {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}
```

This is an illustrative implementation pattern, not React Bits source
code. If the sidebar is inside a non-fixed page flow, calculate height
from that actual layout rather than copying this formula blindly.

## 6. Main Content Area

-   Use a clear page heading and optional short supporting description.
-   Align headings, filters, toolbars, and content cards consistently.
-   Group related controls in a shared toolbar.
-   Use flexible layouts that wrap on smaller widths.
-   Keep the main content readable; do not shrink it excessively to
    preserve optional side panels.
-   Use whitespace to establish hierarchy instead of adding decorative
    borders everywhere.

## 7. Cards and Content Grids

### Card styling

-   White surface.
-   Subtle full border.
-   Consistent radius.
-   Minimal or no shadow unless elevation communicates interaction.
-   Consistent padding and spacing.
-   Hover states should be subtle and must not cause layout shifts.

Suggested radius tokens:

``` css
:root {
  --radius-small: 8px;
  --radius-control: 12px;
  --radius-card: 16px;
  --radius-panel: 20px;
  --radius-pill: 999px;
}
```

### Grid behavior

-   Use CSS Grid with `minmax(0, 1fr)` to prevent content overflow.
-   Choose the number of columns based on available content width, not
    only viewport width.
-   Keep card preview areas consistent when cards are part of the same
    grid.
-   Ensure long labels and titles wrap appropriately.

Example:

``` css
.content-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 18px;
}

.content-card {
  min-width: 0;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-card);
  background: var(--color-surface);
  overflow: hidden;
}
```

Adapt the number of columns to the actual page content and existing
design. Do not force every CSPC ORBIT page into a three-column card
grid.

## 8. Buttons, Inputs, and Filters

### Buttons

-   Primary: CSPC ORBIT blue with white text.
-   Secondary: white or neutral background with a subtle complete
    border.
-   Tertiary: text-style action for low-priority actions.
-   Destructive: consistent danger color, with confirmation for
    destructive operations where appropriate.
-   Maintain consistent heights, padding, and radius for buttons of the
    same type.

### Inputs and search

-   Use a white or subtle neutral surface.
-   Use a complete light border, readable placeholder, and visible focus
    ring.
-   Align icons and text vertically.
-   Keep input heights consistent within a form or toolbar.
-   Provide labels or accessible names; do not rely on placeholders
    alone.

### Interaction states

-   Provide hover, active, focus, disabled, loading, and error states
    where relevant.
-   Keep transitions restrained, generally around 120--200ms for simple
    hover/focus changes.
-   Respect `prefers-reduced-motion`.
-   Do not add decorative animation where it harms readability or
    performance.

## 9. Typography

-   Use the project's existing font if one is already established.
-   Maintain a clear hierarchy between page headings, section headings,
    card titles, body text, labels, and helper text.
-   Use medium or semibold weights for important headings and controls.
-   Keep muted text readable and accessible.
-   Avoid mixing many font families or using oversized headings without
    a clear purpose.

Suggested starting scale:

  Role                Suggested size   Suggested weight
  ----------------- ---------------- ------------------
  Page heading              30--36px           600--700
  Section heading           20--24px                600
  Card title                16--18px                600
  Body text                 14--16px                400
  Navigation item           14--15px           400--500
  Helper text               12--13px                400

Treat these as guidance, not mandatory values for every page.

## 10. Icons and Visual Effects

-   Reuse the icon library already present in CSPC ORBIT.
-   Keep icon size, stroke weight, and alignment consistent.
-   Avoid emoji icons in application navigation.
-   Use gradients only for meaningful branded or decorative moments.
-   If violet/pink effects inspired by React Bits are used, limit them
    to specific decorative visuals or components where they make sense.
-   Do not apply colorful gradients to every card, button, or
    background.
-   Ensure animations do not interfere with forms, navigation, or
    reading.

## 11. Responsive Design

### Desktop

-   Keep the header, sidebar, and main content aligned.
-   Preserve the page's intended outer margins and column gaps.
-   Let the main content use the remaining width.

### Tablet

-   Reduce gutters and gaps where necessary.
-   Collapse optional supporting panels before making the main content
    too narrow.
-   Use fewer grid columns.
-   Adapt the sidebar if its current width no longer fits.

### Mobile

-   Use the project's existing mobile navigation pattern, or implement
    one only if required.
-   Stack toolbars when horizontal space is limited.
-   Use a one-column or appropriately compact content grid.
-   Ensure dialogs fit within the viewport.
-   Prevent horizontal scrolling caused by fixed-width children.
-   Keep touch targets usable.

Suggested breakpoints to validate, not fixed project requirements:

``` css
@media (max-width: 1200px) {
  /* Adapt optional panels and content columns. */
}

@media (max-width: 900px) {
  /* Adapt sidebar and reduce grid columns. */
}

@media (max-width: 600px) {
  /* Use compact navigation and single-column content as appropriate. */
}
```

## 12. Accessibility

-   Use semantic landmarks for header, navigation, main content, and
    complementary areas.
-   Make all interactive controls keyboard accessible.
-   Provide visible focus indicators.
-   Add accessible labels to icon-only buttons and form controls.
-   Maintain sufficient text/background contrast.
-   Do not use color as the only way to communicate status.
-   Provide appropriate alternative text for meaningful images.
-   Respect reduced-motion preferences and browser zoom.

## 13. Rules for Copilot / Coding Agents

Before changing UI: 1. Read this `design.md`. 2. Inspect the actual
page, parent layout, component styles, CSS variables, and responsive
behavior. 3. Reuse existing components, brand tokens, and project
conventions. 4. Identify the root cause of layout issues instead of
applying arbitrary overrides. 5. Apply only the relevant design rules to
the requested page or component. 6. Preserve CSPC ORBIT's routes,
backend logic, database behavior, roles, permissions, and working
interactions. 7. Do not add new features, placeholder navigation, demo
data, or unrelated redesigns. 8. Do not duplicate CSS rules or introduce
competing global styles. 9. Verify the changes at desktop and smaller
viewport sizes. 10. Check alignment, sidebar height, container margins,
scrolling, overflow, and keyboard focus. 11. Compare the result with the
intended reference and refine visible mismatches. 12. Report the files
changed and the checks performed.

## 14. Reference Notes and Limitations

-   Primary visual reference: https://reactbits.dev/
-   React Bits is a component library, so individual demos may use
    different colors, animation styles, and visual treatments.
-   This document intentionally adapts the layout principles rather than
    copying React Bits' entire palette.
-   CSPC ORBIT's own blue-and-white identity takes priority over
    reference-site accent colors.
-   Verify exact colors, fonts, spacing, and breakpoints against the
    live reference and the existing application before treating
    suggested values as exact specifications.

## 15. Quick Summary

**Brand:** CSPC ORBIT blue and white.

**Visual direction:** clean, content-first, restrained, rounded, and
consistent.

**Layout inspiration:** clear top navigation, inset sidebar, spacious
main content, aligned controls, and organized cards.

**Priorities:** consistent margins, correct sidebar height, reliable
scrolling, balanced proportions, readable typography, subtle borders,
restrained accents, responsive behavior, and preserved functionality.
