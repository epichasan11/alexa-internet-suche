// Vercel entry point for the Alexa endpoint (free Hobby plan).
// Vercel builds this file as one serverless function and sends every path to it
// (see vercel.json).
//
// Two modes:
// 1. Direct: TAVILY_API_KEY is set in the Vercel project. src/worker.js handles
//    every request itself (same code as the Cloudflare Worker).
// 2. Relay (default, no keys needed): the Freebuff preview Worker already holds
//    TAVILY_API_KEY and ALEXA_SKILL_ID, but Cloudflare blocks Alexa's Java user
//    agent on *.freebuff.site. Vercel does not block it, so Alexa requests are
//    forwarded unchanged (raw body and signature headers) to that Worker. The
//    Worker still verifies the Alexa signature, the timestamp and the skill ID.
//    Set ALEXA_RELAY_URL to use another target, or leave it empty to disable.
import worker from '../src/worker.js';

const DEFAULT_RELAY_URL = 'https://alexa-internet-suche-oqeub7-preview.freebuff.site';
const RELAY_TIMEOUT_MS = 7400;
const HEALTH_TIMEOUT_MS = 4000;
const RELAY_ERROR_SPEECH =
  'Der Suchdienst ist gerade nicht erreichbar. Versuche es bitte gleich noch einmal.';
const FORWARDED_HEADERS = [
  'content-type',
  'accept',
  'signature',
  'signature-256',
  'signaturecertchainurl',
];

function readEnv(source) {
  const env = {};
  if (!source || typeof source !== 'object') return env;
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === 'string') env[key] = value;
  }
  return env;
}

function relayTarget(env) {
  const configured =
    typeof env.ALEXA_RELAY_URL === 'string' ? env.ALEXA_RELAY_URL.trim() : DEFAULT_RELAY_URL;
  if (!configured) return null;
  try {
    const url = new URL(configured);
    return url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function relayErrorResponse() {
  return jsonResponse({
    version: '1.0',
    response: {
      outputSpeech: { type: 'PlainText', text: RELAY_ERROR_SPEECH },
      reprompt: { outputSpeech: { type: 'PlainText', text: 'Versuche es bitte gleich noch einmal.' } },
      shouldEndSession: false,
    },
  });
}

async function relayAlexaRequest(request, target) {
  const headers = new Headers();
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  let upstream;
  try {
    upstream = await fetch(new URL('/alexa', target), {
      method: 'POST',
      headers,
      body: await request.arrayBuffer(),
      redirect: 'manual',
      signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
    });
  } catch (error) {
    console.error('[vercel] relay failed', { message: error?.message || String(error) });
    return relayErrorResponse();
  }

  // 403 means Cloudflare blocked the relay (for example its bot check); 5xx means
  // the Worker failed. Answer with speech so Alexa does not report an unreachable skill.
  if (upstream.status === 403 || upstream.status >= 500) {
    console.error('[vercel] relay answered with an error', { status: upstream.status });
    return relayErrorResponse();
  }

  const responseHeaders = new Headers({ 'cache-control': 'no-store' });
  const contentType = upstream.headers.get('content-type');
  if (contentType) responseHeaders.set('content-type', contentType);
  return new Response(await upstream.arrayBuffer(), {
    status: upstream.status,
    headers: responseHeaders,
  });
}

async function readRelayHealth(target) {
  try {
    const response = await fetch(new URL('/health', target), {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const payload = await response.json();
    return payload && typeof payload === 'object' ? payload : null;
  } catch {
    return null;
  }
}

// Lets the status page (GET /) render the real state of the relayed Worker for
// the Vercel address. Only used for that page, never for search requests.
function envFromHealth(health) {
  return {
    TAVILY_API_KEY: health.searchConfigured ? 'relay' : '',
    ALEXA_SKILL_ID: health.skillIdCheck ? 'relay' : '',
    REQUIRE_FRESH_ALEXA_CERT: health.freshCertificatesOnly ? 'true' : 'false',
  };
}

export default {
  async fetch(request) {
    const env = readEnv(process.env);
    if (env.TAVILY_API_KEY) {
      return worker.fetch(request, env);
    }

    const relay = relayTarget(env);
    if (!relay) {
      return worker.fetch(request, env);
    }

    const url = new URL(request.url);
    const isAlexaPost =
      request.method === 'POST' && (url.pathname === '/alexa' || url.pathname === '/');
    if (isAlexaPost) {
      return relayAlexaRequest(request, relay);
    }

    if (request.method === 'GET' && url.pathname === '/health') {
      const health = await readRelayHealth(relay);
      return health ? jsonResponse(health) : jsonResponse({ ok: false, error: 'relay_unreachable' }, 502);
    }

    if (request.method === 'GET' && url.pathname === '/') {
      const health = await readRelayHealth(relay);
      if (url.searchParams.get('format') === 'json') {
        return health ? jsonResponse(health) : jsonResponse({ ok: false, error: 'relay_unreachable' }, 502);
      }
      return worker.fetch(request, health ? envFromHealth(health) : env);
    }

    return worker.fetch(request, env);
  },
};
