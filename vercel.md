# Vercel als Host für den Alexa-Skill

Die Freebuff-Adresse (`*.freebuff.site`) blockiert Alexa-Anfragen mit Cloudflare-Fehler 1010. Deshalb soll der Skill auf **Vercel (Hobby-Tarif, kostenlos)** laufen:

- Geplante Adresse: `https://alexa-internet-suche.vercel.app` (Endpunkt `/alexa`); noch nicht dauerhaft deployt (Vercel-Login steht aus). Bis zum Deploy antwortet die Adresse mit 404.
- Kein Bot-Schutz vor dem Endpunkt, kein Ruhezustand, keine Kreditkarte nötig
- Hobby ist nur für private, nicht-kommerzielle Nutzung; Vercel kann Projekte pausieren
- Ein temporärer Vercel-Test-Deploy hat bestätigt: Alexas Java-Kennung bekommt 200/400 statt Cloudflare-403.

## Dateien im Projekt

| Datei | Zweck |
|---|---|
| `api/index.mjs` | Vercel-Funktion für alle Pfade (`/`, `/health`, `/alexa`) |
| `vercel.json` | Rewrites aller Pfade auf `/api/index`, Build `node scripts/build.mjs`, `Cache-Control: no-store`, Ausgabe `dist` |
| `package.json` | Abhängigkeit `node-forge`; `esbuild` wird für den Build gebraucht |

Vercel installiert die Abhängigkeiten, führt `node scripts/build.mjs` aus (erzeugt `src/roots.generated.js` und `dist/worker.js`) und baut daraus die Funktion `api/index.mjs`.

## Zwei Modi

**Relais-Modus (Standard, keine Schlüssel in Vercel):** Ohne `TAVILY_API_KEY` leitet `api/index.mjs` jede Alexa-Anfrage an den Freebuff-Preview-Worker weiter (`https://alexa-internet-suche-oqeub7-preview.freebuff.site/alexa`). Body und Signatur-Header bleiben unverändert. Der Worker prüft Signatur, Zeitstempel und Skill-ID und sucht über Tavily. Dort stehen `TAVILY_API_KEY` und `ALEXA_SKILL_ID` in den Freebuff-Secrets. Vercel braucht keine Schlüssel; `/health` und die Statusseite zeigen trotzdem den echten Zustand des Relais.

**Direkt-Modus:** Im Vercel-Projekt unter **Settings → Environment Variables** `TAVILY_API_KEY` (und am besten `ALEXA_SKILL_ID`) eintragen, **Save**, dann **Redeploy**. Danach antwortet Vercel allein und der Freebuff-Worker wird nicht mehr gebraucht.

Weitere Variablen:

| Name | Bedeutung |
|---|---|
| `ALEXA_RELAY_URL` | Anderes Relais-Ziel. Leer = Relais aus. |
| `ANSWER_DETAIL` | `advanced` liefert längere Antworten (2 Tavily-Credits, langsamer). |
| `REQUIRE_FRESH_ALEXA_CERT` | `true` lehnt abgelaufene Amazon-Zertifikate ab (für öffentliche Skills). |

## Deployen und aktualisieren

- Erster Deploy (nach `npx vercel login`): im Projektordner `npx vercel --prod --yes --project alexa-internet-suche`.
- Mit Git verbunden: Push auf `main` im Repo `epichasan11/alexa-internet-suche` löst einen Deploy aus.
- Ohne Git: `npx vercel --prod`.
- Nach Änderungen an `src/` immer `npm test` (47 Tests) laufen lassen.

## Prüfen

Erst nach dem Deploy aussagekräftig (vorher antwortet die Adresse mit 404):

```bash
curl -s https://alexa-internet-suche.vercel.app/health
# {"ok":true,...,"searchConfigured":true,"skillIdCheck":true,...}

curl -s -o /dev/null -w '%{http_code}\n' -A "Java/1.8.0_392" \
  -X POST https://alexa-internet-suche.vercel.app/alexa \
  -H 'Content-Type: application/json' --data '{"request":{"type":"LaunchRequest"}}'
# 400 = Anfrage kommt beim Skill an und wird nur wegen fehlender Signatur abgelehnt (so gewollt).
# 403 mit "error code: 1010" = Cloudflare blockiert wieder (falsche Adresse?).
```

## Alexa Console

**Build → Endpoint → HTTPS**:

- Default Region: `https://alexa-internet-suche.vercel.app/alexa`
- Zertifikat: **My development endpoint has a certificate from a trusted certificate authority**
- **Save Endpoints**, dann Tab **Test** (Development) oder direkt zum Echo Dot: „Alexa, öffne Internet Suche“.
