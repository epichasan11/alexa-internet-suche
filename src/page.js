function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderStatusPage(origin, config) {
  const base = origin.replace(/\/+$/, '');
  const endpoint = `${base}/alexa`;
  const health = `${base}/health`;

  const row = (label, ok, okText, badText) =>
    `<tr><th>${escapeHtml(label)}</th><td class="${ok ? 'ok' : 'bad'}">${
      ok ? `✓ ${escapeHtml(okText)}` : `✗ ${escapeHtml(badText)}`
    }</td></tr>`;

  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Internet Suche – Status</title>
<style>
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background: #0b1220; color: #e5e7eb; margin: 0; padding: 24px; line-height: 1.5; }
  main { max-width: 720px; margin: 0 auto; }
  h1 { font-size: 1.6rem; margin: 0 0 4px; }
  p.lead { color: #9ca3af; margin: 0 0 20px; }
  .card { background: #111a2e; border: 1px solid #1f2a44; border-radius: 12px; padding: 16px 20px; margin-bottom: 16px; }
  h2 { font-size: 1.1rem; margin: 0 0 10px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 8px 0; border-bottom: 1px solid #1f2a44; vertical-align: top; }
  th { width: 42%; color: #cbd5e1; font-weight: 600; }
  .ok { color: #34d399; }
  .bad { color: #f87171; }
  code { background: #0b1220; border: 1px solid #1f2a44; border-radius: 6px; padding: 2px 6px; font-size: 0.92em; word-break: break-all; }
  a { color: #60a5fa; }
  ol, ul { margin: 8px 0 0; padding-left: 22px; }
  li { margin-bottom: 6px; }
  .warn { color: #fbbf24; margin: 12px 0 0; font-size: 0.95rem; }
</style>
</head>
<body>
<main>
  <h1>Internet Suche</h1>
  <p class="lead">Alexa-Skill für Internetsuche auf dem Echo Dot. Diese Seite zeigt nur den Status des Endpunkts.</p>

  <div class="card">
    <h2>Status</h2>
    <table>
      ${row('Worker läuft', true, 'ja', 'nein')}
      ${row(
        'Tavily-Schlüssel (TAVILY_API_KEY)',
        config.searchConfigured,
        'gesetzt – die Suche ist aktiv',
        'fehlt – Alexa kann noch nicht suchen',
      )}
      ${row(
        'Skill-ID (ALEXA_SKILL_ID)',
        config.skillIdCheck,
        'gesetzt – nur dein Skill wird akzeptiert',
        'fehlt – jeder Alexa-Skill kann den Endpunkt aufrufen',
      )}
      ${row(
        'Nur frische Zertifikate (REQUIRE_FRESH_ALEXA_CERT)',
        config.freshCertificatesOnly,
        'an',
        'aus – Entwicklungsmodus',
      )}
    </table>
    ${
      config.searchConfigured
        ? ''
        : '<p class="warn">Der Schlüssel fehlt noch. Trage ihn in deinen Secrets ein (Freebuff: Sites → Alexa Internet Suche → Secrets → Preview; Vercel: Settings → Environment Variables) – als <code>TAVILY_API_KEY</code>.</p>'
    }
  </div>

  <div class="card">
    <h2>Endpunkt für die Alexa Console</h2>
    <p>Unter <strong>Build → Endpoint → HTTPS</strong> diese URL eintragen:</p>
    <p><code>${escapeHtml(endpoint)}</code></p>
    <p>Health-Check (rohes JSON): <a href="${escapeHtml(health)}">${escapeHtml(health)}</a></p>
  </div>

  <div class="card">
    <h2>So einrichten</h2>
    <ol>
      <li>Auf <a href="https://app.tavily.com/home" rel="noopener noreferrer">app.tavily.com</a> kostenlos anmelden und den Schlüssel kopieren (beginnt mit <code>tvly-</code>).</li>
      <li>In Freebuff: <strong>Sites → Alexa Internet Suche → Secrets → Preview</strong> → Name <code>TAVILY_API_KEY</code>, Wert einfügen, speichern. (Beim Direktmodus in Vercel: <strong>Settings → Environment Variables</strong>.)</li>
      <li>In der Alexa Developer Console den Skill öffnen, die Skill-ID kopieren und als <code>ALEXA_SKILL_ID</code> ebenfalls speichern (Freebuff-Secrets oder Vercel Environment Variables).</li>
      <li>Diese Seite neu laden. Beide Punkte müssen grün sein.</li>
      <li>In der Alexa Console unter <strong>Build → Interaction Model → JSON Editor</strong> das Modell aus <code>skill-package/interactionModels/custom/de-DE.json</code> einfügen, speichern und bauen. Dann <strong>Build → Endpoint → HTTPS</strong> mit der URL oben, Zertifikat „trusted certificate authority“, speichern.</li>
      <li>Im Tab <strong>Test</strong> auf <strong>Development</strong> stellen und testen.</li>
    </ol>
    <p class="lead" style="margin-top:12px">Schlüssel nie in den Chat, in Dateien oder auf Screenshots schreiben – nur in die Secrets.</p>
  </div>
</main>
</body>
</html>`;
}
