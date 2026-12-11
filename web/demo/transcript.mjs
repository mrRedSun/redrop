// Escape real command output before putting it in the terminal-style capture.
export function transcriptPage(transcript) {
  const escaped = transcript
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>CLI demo transcript</title>
    <style>
      body {
        margin: 0;
        background: #161a18;
        color: #edf1e9;
        font: 17px/1.85 ui-monospace, monospace;
        padding: 55px;
      }
      main {
        border: 1px solid #3b443e;
        border-radius: 12px;
        background: #202620;
        overflow: hidden;
      }
      header {
        padding: 14px 24px;
        border-bottom: 1px solid #3b443e;
        color: #b7c3b6;
        font: 13px system-ui;
      }
      pre {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        padding: 20px 26px;
        margin: 0;
      }
      footer {
        font: 13px system-ui;
        color: #b7c3b6;
        margin-top: 18px;
      }
    </style>
  </head>
  <body>
    <main>
      <header>redrop · Real CLI output from the isolated demo</header>
      <pre>${escaped}</pre>
    </main>
    <footer>Fictional content. The local demo link is temporary.</footer>
  </body>
</html>`
}
