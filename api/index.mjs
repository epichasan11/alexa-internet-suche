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
import { renderStatusPage } from '../src/page.js';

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

function isCloudflareBlock(body) {
  try {
    const text = new TextDecoder().decode(body);
    return /error code:\s*\d+/i.test(text) || /cloudflare/i.test(text);
  } catch {
    return false;
  }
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

  const body = await upstream.arrayBuffer();

  // 5xx means the Worker failed. A Cloudflare block (bot check) answers 403 with
  // "error code: ...". Both get speech so Alexa does not report an unreachable skill.
  // Other 403 answers (for example a request for a different skill ID) pass through.
  if (upstream.status >= 500 || (upstream.status === 403 && isCloudflareBlock(body))) {
    console.error('[vercel] relay answered with an error', { status: upstream.status });
    return relayErrorResponse();
  }

  const responseHeaders = new Headers({ 'cache-control': 'no-store' });
  const contentType = upstream.headers.get('content-type');
  if (contentType) responseHeaders.set('content-type', contentType);
  return new Response(body, {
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

// Status page (GET /) for the Vercel address, built from the relayed Worker health.
function statusPageResponse(origin, health) {
  const config = {
    searchConfigured: Boolean(health?.searchConfigured),
    skillIdCheck: Boolean(health?.skillIdCheck),
    freshCertificatesOnly: Boolean(health?.freshCertificatesOnly),
  };
  return new Response(renderStatusPage(origin, config), {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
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
      return statusPageResponse(url.origin, health);
    }

    return worker.fetch(request, env);
  },
};
