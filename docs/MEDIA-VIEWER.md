# Single-file media viewer

The media player runs only on redrop's own single-file page. Raw files,
downloads, HTML artifacts and artifact frames keep their original bytes.
The player uses the existing `viewer.js` and `viewer.css` assets and their
path-pinned CSP. It loads no libraries and needs no build step.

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
still works without JavaScript. Browsers without dialog support also retain
native controls.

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
on/off behavior, pinned CSP and byte-for-byte raw/download responses.
`go vet ./...` and the commands `npm run lint`, `npm run typecheck` and
`npm test` in `web/` check the existing application code and viewer behavior.

For browser verification, use a disposable server and upload a portrait MP4,
a landscape MP4, an MP3 and a large image. Check both 1280×720 and 390×844.
Include playback and keyboard actions, image zoom/pan, mode persistence,
blocked localStorage, native controls without JavaScript, fullscreen,
picture-in-picture, touch taps, light/dark appearance and CSP/console errors.
Do not restart a shared development server or use a production CLI config.
