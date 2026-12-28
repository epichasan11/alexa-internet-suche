# Alexa Internetsuche für Echo Dot

Ein eigener Alexa-Skill mit dem Namen **„Internet Suche“**. Alexa sucht damit im Web, fasst die Antwort auf Deutsch zusammen und nennt die wichtigsten Quellen in der Alexa-App.

> **Wichtig:** Das ist kein Eingriff in Alexa selbst. Die Suche läuft nur, wenn du den Skill aufrufst („Alexa, öffne Internet Suche“ oder „Alexa, frage Internet Suche …“). Normale Fragen beantwortet Alexa weiter wie bisher. Es ist auch keine echte Google-Suche: Die Websuche läuft über die [Tavily Search API](https://tavily.com).

## Status

- **Vercel ist vorbereitet, aber noch nicht dauerhaft deployt.** Der Code für den Vercel-Endpunkt (`api/index.mjs`) ist fertig und getestet. Ein temporärer Vercel-Test-Deploy hat bestätigt, dass Vercel Alexas Anfragen nicht blockiert; die Freebuff-Adresse (`*.freebuff.site`) blockiert sie mit Cloudflare-Fehler 1010.
- Für den dauerhaften Deploy muss sich der Besitzer einmal bei Vercel anmelden (Device-Login). Danach im Projektordner: `npx vercel --prod --yes --project alexa-internet-suche` (Vercel Hobby-Tarif, kostenlos).
- Danach prüfen: `https://alexa-internet-suche.vercel.app/health` muss `"ok": true` liefern. Erst dann in der Alexa Console umstellen. Bis zum Deploy antwortet die Vercel-Adresse mit 404.
- Im Relais-Modus hält der Freebuff-Preview-Worker den Tavily-Schlüssel und die Skill-ID. Vercel braucht dann keine eigenen Schlüssel. Mehr dazu in [vercel.md](vercel.md).
- **Noch nicht geprüft:** eine echte Suche über Tavily mit Alexa und ein Test mit dem Echo Dot. Dafür in der Alexa Console die Endpunkt-URL auf Vercel umstellen und auf dem Echo Dot fragen.
- Die Freebuff-Produktion ist nicht veröffentlicht und wird nicht gebraucht.

| | URL |
|---|---|
| Vercel-Endpunkt (für die Alexa Console, nach dem Deploy) | `https://alexa-internet-suche.vercel.app/alexa` |
| Vercel-Statusseite (nach dem Deploy) | `https://alexa-internet-suche.vercel.app/` |
| Vercel-Health (JSON, nach dem Deploy) | `https://alexa-internet-suche.vercel.app/health` |
| Freebuff-Preview (Relais, hält den Tavily-Schlüssel) | `https://alexa-internet-suche-oqeub7-preview.freebuff.site/` |
| GitHub-Repo | `https://github.com/epichasan11/alexa-internet-suche` |

Die Health-Antwort zeigt `"searchConfigured": true`, sobald der Tavily-Schlüssel verfügbar ist, und `"skillIdCheck": true`, sobald nur dein Skill akzeptiert wird.

## Wie es funktioniert

```
Echo Dot → Alexa → Vercel (api/index.mjs) → Freebuff-Worker (Signatur, Skill-ID, Tavily) → Antwort
```

- **Relais-Modus (Standard, keine Schlüssel in Vercel):** `api/index.mjs` leitet Alexas POST-Anfrage mit unverändertem Body und den Signatur-Headern an den Freebuff-Preview-Worker weiter. Der Worker prüft Signatur, Zeitstempel und Skill-ID weiterhin selbst und ruft Tavily auf. Cloudflare lässt die Anfrage von Vercel durch, weil Vercel nicht mit Alexas Java-Kennung ankommt.
- **Direktmodus:** Ist im Vercel-Projekt `TAVILY_API_KEY` gesetzt, erledigt der Vercel-Endpunkt alles selbst (gleicher Code wie der Worker). Dann werden Freebuff und Cloudflare nicht mehr gebraucht.
- `ALEXA_RELAY_URL` ändert das Relais-Ziel; ein leerer Wert schaltet das Relais ab. Weitere Worker-Variablen (nur bei Bedarf): `ANSWER_DETAIL` (`basic` oder `advanced`), `REQUIRE_FRESH_ALEXA_CERT` (`true` lehnt abgelaufene Amazon-Zertifikate ab).

## Einrichtung

### 0. Vercel deployen (einmalig)

Ohne Deploy liefert `https://alexa-internet-suche.vercel.app` noch 404. Nach der Anmeldung bei Vercel (Device-Login) genügt im Projektordner:

```bash
npx vercel --prod --yes --project alexa-internet-suche
```

Prüfen: `curl -s https://alexa-internet-suche.vercel.app/health` muss `"ok":true` und `"searchConfigured":true` zeigen. Hat Vercel einen anderen Projektnamen vergeben (die URL weicht ab), die echte URL in der Alexa Console und in dieser Doku einsetzen.

### 1. Alexa Console auf den Vercel-Endpunkt umstellen

1. [Alexa Developer Console](https://developer.amazon.com/alexa/console/ask) öffnen und den Skill **Internet Suche** wählen.
2. Tab **Build → Endpoint → HTTPS**:
   - Default Region: `https://alexa-internet-suche.vercel.app/alexa`
   - Zertifikat: **My development endpoint has a certificate from a trusted certificate authority**
   - **Save Endpoints**
3. Tab **Test**, oben **Development** wählen und tippen: „öffne internet suche“.

### 2. Auf dem Echo Dot testen

1. Alexa-App mit demselben Amazon-Konto wie in der Developer Console öffnen.
2. **Mehr → Skills & Games → Deine Skills → Dev** → bei **„Internet Suche“** auf **Aktivieren** tippen.
3. Zum Echo Dot sagen:
   - **„Alexa, öffne Internet Suche“** → dann die Frage sagen, z. B. „Was ist die Hauptstadt von Australien?“
   - oder in einem Satz: **„Alexa, frage Internet Suche, was ist die Hauptstadt von Australien?“**
   - oder: **„Alexa, frage Internet Suche nach dem Wetter in Berlin“**

Nach jeder Antwort bleibt der Skill offen, du kannst direkt weiterfragen. „Hilfe“ erklärt die Bedienung, „Stopp“ oder „Danke“ beendet den Skill.

### Tavily-Schlüssel und Skill-ID

Beide stehen bereits in Freebuff unter **Sites → Alexa Internet Suche → Secrets → Preview**. Der Vercel-Endpunkt nutzt sie über das Relais. Nur für den Direktmodus trägst du sie zusätzlich in Vercel ein: Projekt → **Settings → Environment Variables** → `TAVILY_API_KEY` und `ALEXA_SKILL_ID` → **Save** → **Redeploy**. Schlüssel nie in Dateien, Screenshots oder in den Chat schreiben.

## Aufbau

```
api/index.mjs        Vercel-Einstiegspunkt (Direkt- und Relais-Modus)
vercel.json          Vercel-Konfiguration (Build, Rewrites, kein Cache)
src/
  worker.js          Worker-Logik: Routen /
  alexa.js           Absichten, deutsche Antworten, Fehlermeldungen
  search.js          Tavily-Aufruf, Textbereinigung, Kürzung, Karte
  alexa-verify.js    Prüfung von Signatur, Zertifikatskette, Zeitstempel, Skill-ID
  extra-roots.js     Legacy-Vertrauensanker (VeriSign G5) für Amazons Alt-Kette
  page.js            Statusseite (HTML)
  roots.generated.js automatisch erzeugt (nicht bearbeiten)
skill-package/interactionModels/custom/de-DE.json   Alexa-Interaktionsmodell
scripts/build.mjs    erzeugt src/roots.generated.js und dist/worker.js
test/                Tests (node --test) inkl. echter Amazon-Zertifikatsketten
vercel.md            Betrieb und Umzug auf Vercel
```

- **Endpunkt:** `POST /alexa` (oder `POST /`) mit Alexa-JSON, Antwort als JSON.
- **Status:** `GET /` zeigt im Browser eine Statusseite, `GET /health` oder `GET /?format=json` liefert JSON.
- **Suche:** Tavily `search_depth: "basic"`, 5 Ergebnisse, `include_answer: "basic"`, `language: "de"`, `country: "germany"`, Timeout 6 s (Alexa wartet ca. 8 s).
- **Antwort:** Tavily-Antwort oder längster Snippet, bereinigt (kein Markdown, keine URLs, keine Zitate), auf ca. 700 Zeichen gekürzt. In der Alexa-App erscheint eine Karte mit Antwort und bis zu 3 Quellen.
- **Sicherheit:** Der Worker akzeptiert nur Anfragen mit gültiger `Signature-256`, gültigem Zeitstempel (±150 s), gültiger Zertifikatskette mit SAN `echo-api.amazon.com` und – wenn gesetzt – deiner Skill-ID. Abfragen und Schlüssel werden nicht geloggt.

### Besonderheit: abgelaufenes Amazon-Zertifikat

Die offizielle Amazon-URL `https://s3.amazonaws.com/echo.api/echo-api-cert.pem` liefert derzeit ein Zertifikat, das 2015 abgelaufen ist; auch `echo-api-cert-12.pem` ist von 2023. Deshalb akzeptiert der Worker im Standardmodus (`REQUIRE_FRESH_ALEXA_CERT` nicht `true`) ein abgelaufenes **Blattzertifikat**, prüft aber weiterhin Signatur, SAN, vollständige Kette bis zu einer vertrauenswürdigen Wurzel und den Zeitstempel. Für einen öffentlich veröffentlichten Skill wäre der strenge Modus nötig; als privater Entwicklungs-Skill ist der Fallback derzeit der praktikable Weg.

## Entwicklung

Voraussetzungen: Node.js ≥ 20 (getestet mit 24) und npm.

```bash
npm install       # Abhängigkeiten installieren
npm run build     # Wurzeln einbetten, dist/worker.js bauen
npm test          # baut und führt alle Tests aus (47)
npm run dev       # lokaler Worker auf http://127.0.0.1:8787
```

- Tests ohne Netz: eigene Test-PKI für gültige, abgelaufene, falsche SAN-, zukünftige und nicht vertrauenswürdige Ketten; echte Amazon-Ketten als Fixtures; dazu Tests für den Vercel-Einstiegspunkt (Direkt- und Relais-Modus).
- Vercel baut bei jedem Deploy `node scripts/build.mjs`; `src/roots.generated.js` und `dist/` entstehen dabei und stehen nicht im Repo.
- Deploy auf Vercel: Push auf `main` (Git-Integration) oder `npx vercel --prod`. Details in [vercel.md](vercel.md).
- Deploy auf Freebuff Sites (Relais): Manifest `freebuff-site.json`, Site-ID in `site-id.txt` (nur lokal, nicht im GitHub-Repo).

## Fehlersuche

| Problem | Ursache / Lösung |
|---|---|
| Alexa: „Ich kann den angeforderten Skill nicht erreichen“ | Endpoint-URL in der Alexa Console muss auf `https://alexa-internet-suche.vercel.app/alexa` zeigen, SSL-Option „trusted certificate authority“, und die Vercel-Seite muss unter `…/health` `"ok":true` liefern. Die alte Freebuff-Adresse blockiert Alexa (Cloudflare 403, Fehler 1010). |
| Vercel-`/health` zeigt `searchConfigured:false` | Der Relais-Worker ist nicht erreichbar oder hat keinen Schlüssel. Freebuff-Preview und deren Secrets prüfen. |
| „Der Suchdienst ist gerade nicht erreichbar“ | Vercel konnte das Relais nicht erreichen (Zeitüberschreitung, Cloudflare-403 oder 5xx). Kurz warten und erneut fragen; sonst Freebuff-Preview prüfen oder auf Direktmodus umstellen. |
| „Der Suchdienst ist noch nicht eingerichtet“ | Im Direktmodus fehlt `TAVILY_API_KEY` in Vercel. |
| „Der Suchdienst hat den API Schlüssel abgelehnt“ | Tavily-Schlüssel falsch oder widerrufen. In Freebuff-Secrets (bzw. Vercel) ersetzen. |
| „Das Suchkontingent ist aufgebraucht“ | Monatslimit von Tavily erreicht (Free-Tier 1.000 Credits). |
| „ausgelastet“ / „zu lange gedauert“ | Tavily war langsam oder ratenbegrenzt. Kurz warten und erneut fragen. |
| „Dazu habe ich leider nichts gefunden“ | Frage anders oder konkreter formulieren. |
| Echo Dot findet den Skill nicht | Skill muss im Test-Tab auf **Development** stehen, Echo Dot mit demselben Amazon-Konto angemeldet sein und unter **Deine Skills → Dev** aktiviert werden. Den genauen Aufrufnamen sagen. |
| Modell-Build lehnt `internet suche` ab | Eindeutigeren Aufrufnamen in der JSON setzen, z. B. `internet suchhelfer`, und erneut bauen. |
| Keine Antwort oder 400 im Log | Meist Signatur-/Zertifikatsprüfung: Das Log zeigt nur den Grund, nicht die Frage. Bei neuem Amazon-Zertifikat ggf. `npm test` und Build erneuern. |
