# Single-file media viewer

The media player runs only on redrop's own single-file page. Raw files,
downloads, HTML artifacts and artifact frames keep their original bytes.
The player is typed code under `web/apps/share/src/media/` (pure state and
shortcuts, control creation over the shared icon registry
generated from `web/packages/design/specs/icons.json` into `web/packages/design/src/icons.gen.ts`, sizing, image pan/zoom and audio/video wiring).
The file page's share build entry loads it as a lazy chunk only when the
page has a media preview, under a CSP that lists exactly the entry's
manifest files. Its styles (`web/apps/share/src/styles/media.css`) are part of the
file page's one stylesheet, loaded with the entry; the lazy chunk carries
no CSS. It loads no libraries. Its runtime height and progress are CSSOM
custom-property writes (`--viewer-*`), which `style-src` does not govern;
the browser gate checks both under the strict policy.

## Viewing media

Fit is the default for images and videos. It reserves room for the title,
actions, controls and footer, keeping the original aspect ratio against the
page's neutral background. Small viewports have a 160 px preview floor;
exceptionally short windows or long titles can therefore require scrolling.

Actual size shows native pixels in a scrollable preview. Images support
click or Enter/Space to zoom, and pointer dragging to pan while zoomed.
Theater removes the card's width limit and still fits the media vertically.
The mode is saved in localStorage on that artifact's origin. Blocked or
unavailable storage does not prevent viewing or changing modes.

Video and audio have custom playback, seeking, volume, speed and loop
controls. Video also has frame stepping, fullscreen and picture-in-picture
where the browser supports them. The timeline shows buffered islands and a
pointer hover time. Video controls hide after 2.5 seconds of playback, but
remain available on pointer movement or keyboard focus. Audio controls stay
visible. Native controls remain in the server-rendered markup, so playback
still works without JavaScript. The script removes them only after the whole
replacement is attached; if the media chunk fails to load or mounting fails
part way, the native controls stay and nothing partial remains. Browsers
without dialog support also retain native controls.

Resolution and duration appear beside the file size and MIME type after
metadata loads. A bounded sample of video frame callbacks can add a measured
frame rate during playback. Irregular samples are omitted. Frame stepping
uses that rate when known, or 30 fps otherwise. Browser seeking and codec
behavior determine the precision; this is not a frame-accurate editing tool.

## Keyboard shortcuts

Shortcuts apply to video and audio while the file page has focus. They do not
intercept typing, native slider/select interactions, button activation or an
open info panel. Press `?` to open the complete shortcut list; Escape closes
it. The list adapts for audio, which has no frame or screen controls.

| Key | Action |
| --- | --- |
| Space / K | Play or pause |
| J / L | Seek backward or forward 10 seconds |
| Left / Right | Seek backward or forward 5 seconds |
| Up / Down | Raise or lower volume |
| M | Mute or unmute |
| 0–9 | Seek to 0–90% |
| , / . | Previous or next frame, video only |
| F | Toggle fullscreen, video only |
| T | Toggle Theater |

## Verification

`go test ./...` covers template output, native fallback controls, info-panel
on/off behavior, the exact entry CSP and byte-for-byte raw/download
responses. `npm test` in `web/` runs the player's unit tests: state,
shortcut mapping, and jsdom tests of mounting order, failed mounts,
disposal, keyboard actions and image zoom with blocked storage.

`npm run test:browser` includes `TestViewerBrowser`, which runs the
production handler on disposable state and checks in Chromium, at
1280×800 and 390×844 in light and dark: keyboard playback, seeking, volume,
Theater and the shortcut dialog, typing in the feedback field, overflow,
CSP violations, native controls without JavaScript or with the media chunk
blocked, the failure message for unplayable video, image zoom, and
Open raw/Download byte equality. Fullscreen, picture-in-picture and
measured frame rates still need a manual check with real MP4 files on a
disposable server. Do not restart a shared development server or use a
production CLI config.
