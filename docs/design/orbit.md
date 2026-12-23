# Orbit and interaction design

The shared UI uses Orbit for product and status symbols. Edit the paths and accent strokes in
`scripts/orbit.mjs`, then run `node scripts/ui-icons.mjs`. Neutral controls inherit the text colour.
Use connected strokes for navigation accents so they cannot be confused with unread badges.
Status marks retain their meaning colours. The workspace avatars and loading scenes have separate sources.

## Motion decisions

The default curve is the existing Ubyss ease. Short transitions settle in 140–180 ms. Avoid motion that
delays a task or requires hovering to discover an action. The following choices apply the linked patterns
to Ubyss. The durations and distances are local design decisions.

| Interaction | Where and why |
| --- | --- |
| Toggle squash | Compress the thumb during a press. Keep the label and hit area stable and use native checked state for keyboard and assistive technology. [WAI switch pattern](https://www.w3.org/WAI/ARIA/apg/patterns/switch/) |
| Magnetic buttons | Limit attraction to about two pixels horizontally on primary actions with a fine hover pointer. No touch, keyboard or destructive action depends on it. [Pointer accuracy](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/pointer) |
| Tab glide | Move the selected background between adjacent positions using the previous and current rectangles. Skip the glide when controls wrap across lines. [Shared layout transitions](https://motion.dev/docs/react-layout-animations) |
| Skeleton handoff | Reserve catalogue card space during an empty fetch. Delay placeholder visibility 160 ms and display real data immediately. Keep existing results during pagination. [Carbon loading patterns](https://www.carbondesignsystem.com/building-blocks/core/patterns/loading) |
| Button to progress | Pending account and connection actions use the existing mascot and a one-time underline transition. The request controls the busy state. No percentage is implied. [Status messages](https://www.w3.org/WAI/WCAG21/Understanding/status-messages) |
| Menu origin | Derive the pivot from the anchor and final clamped position, including menus that open upward. [Radix menu placement](https://www.radix-ui.com/primitives/docs/components/dropdown-menu) |
| Search expansion | Keep search visible on Settings and Connections. Expand on focus without displacing adjacent controls. [Carbon search](https://carbondesignsystem.com/components/search/usage/) |
| Velocity tilt | Horizontal pointer speed determines rotation, capped at two degrees. Only single workflow nodes tilt. Saved coordinates and keyboard moves are unchanged. [Velocity](https://motion.dev/docs/react-use-velocity) |

[Reduced motion](https://www.w3.org/WAI/WCAG22/Understanding/animation-from-interactions.html) applies
to CSS and scripted animation. Test with keyboard navigation, reduced motion, short windows, touch widths,
slow requests and interrupted drags. See `e2e/orbit.spec.ts`.
