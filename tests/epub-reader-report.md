# EPUB Reader Accessibility test report

The changes apply to the integrated EPUB reader. It renders sanitized chapters in the existing content area so the widget can use the same text, navigation and visual engines. Reader features are available under **Contents → Book tools**. The reader still opens a fresh upload at page one and restores the active upload on a tab refresh. **Resume last position** is available after the reader opens a previously read file again.

## Verification

- The production widget bundle built successfully.
- The focused automated suites passed 40 out of 40 tests.
- Local Chrome smoke tests passed with 1,100 px and 390 px reader viewports. Both opened a real EPUB, rendered the expected spread or single page, preserved SVG alternative text, found text in a fixed-layout chapter, rendered MathML, saved a bookmark and switched to continuous scrolling.
- The full suite passed 124 out of 127 tests, in addition to 25 voice command checks and 8 sticky shortcut checks. The three remaining failures reproduce on the previous code. They cover the main-mode list expectation, profile controls and dynamic links in the website widget. The previous EPUB color-vision failure now passes.

```sh
npm run build
node --test tests/epub-reader.test.cjs tests/image-alt-text.test.mjs tests/server.test.mjs tests/widget-loading.test.cjs tests/reading-speed.test.cjs
npm test
```

## Reader and format results

| Feature | Expected behavior | Actual result and coverage |
| --- | --- | --- |
| EPUB 2 and EPUB 3 upload | Read EPUB 2 NCX and EPUB 3 navigation, including fragment links. Preserve spine order. | **Pass.** Tested packaged EPUB 2 and EPUB 3 fixtures, nested navigation targets, a blank spine page and a 100 MB EPUB. |
| Invalid, corrupt and protected books | Reject broken archives and encrypted content with clear messages. | **Pass.** Tests cover truncated ZIPs, CRC mismatches, disallowed archive paths, encryption flags and protected resource declarations. Unprotected fonts can load. Obfuscated fonts use fallbacks. |
| Book metadata and cover | Show title, author, packaged cover and available publisher accessibility summary. | **Pass.** Package metadata and a declared SVG cover were checked. |
| Reflowable and fixed pages | Keep reflowable pages navigable and fit a declared fixed canvas into the reading pane. | **Pass for tested fixtures.** Includes a per-item fixed-layout override, declared canvas dimensions, desktop spread and narrow single-page rendering. |
| Search, bookmarks, progress and resume | Search the full spine and return to saved locations. | **Pass.** Tested Tamil search, jumping to a result, bookmark persistence, progress, explicit resume, refresh restoration and starting a fresh upload at page one. History is stored as per-book positions and bookmarks on the device. |
| RTL, vertical writing and text languages | Preserve chapter direction, language and writing mode. | **Pass for markup and reader direction.** Tested Tamil, Arabic, RTL page progression and the vertical writing declaration. Vertical sections use a scrollable pane. |
| Tables, MathML, SVG and links | Preserve meaningful semantics and safe navigation. | **Pass for tested fixtures.** Checked table header references, native MathML, publisher SVG descriptions, linked images, NCX targets and keyboard focus after internal navigation. |
| Embedded fonts | Can load unprotected packaged fonts without requesting remote book resources. | **Pass for font extraction and style mapping.** Tested an embedded WOFF2 font and local font references. Visual coverage across font formats and browsers is incomplete. |
| Audio, video and media overlays | Expose native controls and play supported packaged narration clips. | **Pass for controls, parsing and playback sequencing.** Tested local video and captions markup, SMIL clip times, audio highlights, pause/stop controls and object URL cleanup. Native decoding across codecs was outside the automated run. |
| Image preview and full screen | Open a zoomable preview and return focus. Use browser full screen when available. | **Pass for reader controls.** Tests cover zoom, preserving the publisher description and triggering the browser full-screen API with a test double. |
| Performance and offline use | Keep the reader responsive and preserve local uploads. | **Pass for archive size guard and viewport smoke.** The reader mounts only the active spread in paginated mode, caches recent page measurements and uses browser image lazy loading. The parser indexes and sanitizes the spine at upload for search and link navigation. Continuous reading mounts all chapters. Local book rendering works once the reader assets have loaded. Generated descriptions require a reachable provider. |

## Accessibility settings audit

The existing EPUB settings panel provides 46 settings. The table records the expected reader behavior and the scope of the available test evidence. Grouped checks do not establish a pass for every setting, combination, file type or assistive technology.

| Settings | Expected in EPUB content | Actual and test status |
| --- | --- | --- |
| Dyslexia Mode, Cognitive Disability, Cognitive Reader Mode, Font Size, Spacing Preset, Text Align, Simplified Text Mode | Change the mounted text while keeping its page and reading order. | **Pass for tested formatting combinations.** Existing font and simplification suites exercise those engines. Low vision and cognitive profiles also need individual manual checks. |
| Grayscale Mode, Color Blindness Mode, Light Contrast, Dark Contrast, Contrast, Visual Adjustments, High Saturation, Low Saturation, Text Color, Background Color, Title Color | Change the publication’s appearance, including book images where applicable. | **Pass for tested EPUB color-vision and restore cases.** Existing suite covers additional color controls. Full combinations on fixed canvases need manual checks. |
| Highlight Links, Highlight Titles, Paragraph Highlight | Identify the target content without changing its link action or position. | **Partial.** Scoped visual application and navigation are covered. Individual visual affordances need manual checks across publication layouts. |
| Reading Guide, Reading Mask, Text Magnifier, Focus, Distraction-Free Mode | Apply reading aids over the content area while retaining reader controls. | **Partial.** Existing scoped engines are reused. Mouse, touch and keyboard interaction need manual checks on a range of viewport sizes. |
| Text to Speech, Reading Speed | Reuse the speech engine, honor chapter language, highlight the current passage and stop on page turns. | **Pass for speech-engine tests.** Tests check Tamil language selection, caption deduplication, speed changes, pause/resume and navigation stop. Voice quality depends on installed browser and OS voices. |
| Summary, Reading Progress | Work with the publication content and expose the reading position. | **Pass for reader progress.** The existing summary engine remains scoped to the publication. Summary quality and long-book combinations need manual validation. |
| Keyboard Navigation, Skip to Main Content, Large Click Targets, Switch Navigation, Sticky Keys, Voice Commands, Dark Cursor, Light Cursor | Support navigation in the reader without relocating content unnecessarily. | **Partial.** Automated coverage includes the EPUB link target, keyboard page behavior, shared switch and shortcut tests, and cursor behavior. Voice input requires a microphone and a manual test. |
| Simplified Navigation, Heading Navigation, Link Navigation | Read publication structure and move to the intended page or anchor. | **Pass for EPUB link and anchor navigation.** The separate website dynamic-link test remains a baseline failure. Heading and simplified navigation combinations need manual checks. |
| Notifications, Screen Reader, Announcements, Preferences, Profiles | Retain widget behavior, apply preferences after page changes, and reset without closing the EPUB. | **Partial.** EPUB color reapplication, active-document retention and preference storage are exercised. The website profile fixture remains a baseline failure. Screen-reader interaction requires dedicated testing. |
| Image Alternative Text | Keep publisher alt text and captions distinct, skip decorative images and identify generated output separately. | **Pass for tested fixtures.** Tests cover SVG descriptions, Tamil alt text, empty and missing alt, publisher captions, linked illustrations, retry behavior and restoration on disable. Long publisher descriptions can also be read in the image preview. |

## Remaining verification

- Complex publisher styles, complete synthetic-spread rules, embedded font obfuscation and every fixed-layout variation are outside the verified support. The reader retains a safe subset of publisher formatting.
- Media-overlay support is limited to supported packaged clips and text anchors. Browser codec support and advanced SMIL timing behavior need broader testing.
- Photo fixture coverage is incomplete. The automated checks exercise illustrations and caption workflows with test responses. A manual quality pass across real people, animals, vehicles and charts is still needed.
- NVDA, JAWS, VoiceOver and TalkBack were not tested in this run. The report does not certify WCAG, EPUB or WAI-ARIA conformance.

Reference standards used for scope and terminology. [EPUB 3.3](https://www.w3.org/TR/epub-33/), [EPUB Accessibility 1.1](https://www.w3.org/TR/epub-a11y-11/), [WCAG 2.2](https://www.w3.org/TR/WCAG22/), [WAI-ARIA](https://www.w3.org/TR/wai-aria-1.2/).
