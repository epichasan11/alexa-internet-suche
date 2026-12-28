import { handleAlexaRequest } from './alexa.js';
import { RequestVerificationError, verifyAlexaRequest } from './alexa-verify.js';
import { renderStatusPage } from './page.js';

const MAX_BODY_BYTES = 128 * 1024;

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function configSummary(env) {
  return {
    ok: true,
    service: 'alexa-internetsuche',
    endpoint: '/alexa',
    searchConfigured: Boolean(env.TAVILY_API_KEY),
    skillIdCheck: Boolean(env.ALEXA_SKILL_ID),
    freshCertificatesOnly: env.REQUIRE_FRESH_ALEXA_CERT === 'true',
  };
}

export default {
  async fetch(request, env = {}) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204 });
    }

    if (request.method === 'GET' && url.pathname === '/health') {
      return jsonResponse(configSummary(env));
    }

    if (request.method === 'GET' && url.pathname === '/') {
      const wantsJson = url.searchParams.get('format') === 'json';
      if (wantsJson) {
        return jsonResponse(configSummary(env));
      }

      return new Response(renderStatusPage(url.origin, configSummary(env)), {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
        },
      });
    }

    if (url.pathname !== '/' && url.pathname !== '/alexa') {
      return jsonResponse({ ok: false, error: 'not_found' }, 404);
    }

    if (request.method !== 'POST') {
      return new Response('Method Not Allowed', {
        status: 405,
        headers: { allow: url.pathname === '/alexa' ? 'POST' : 'GET, POST' },
      });
    }

    let rawBody;
    try {
      rawBody = await request.text();
    } catch {
      return new Response('Bad Request', { status: 400 });
    }

    if (new TextEncoder().encode(rawBody).length > MAX_BODY_BYTES) {
      return new Response('Payload Too Large', { status: 413 });
    }

    let envelope;
    try {
      envelope = await verifyAlexaRequest({
        rawBody,
        headers: request.headers,
        skillId: env.ALEXA_SKILL_ID || '',
        allowExpiredCertificate: env.REQUIRE_FRESH_ALEXA_CERT !== 'true',
      });
    } catch (error) {
      const status = error instanceof RequestVerificationError ? error.httpStatus : 400;
      console.warn('[alexa] request rejected', {
        reason: error?.message || String(error),
        status,
      });
      return new Response('Bad Request', { status });
    }

    try {
      const alexaResponse = await handleAlexaRequest(envelope, {
        tavilyApiKey: env.TAVILY_API_KEY || '',
        answerDetail: env.ANSWER_DETAIL || 'basic',
        logger: console,
      });
      return jsonResponse(alexaResponse);
    } catch (error) {
      console.error('[alexa] handler error', { message: error?.message || String(error) });
      return jsonResponse({
        version: '1.0',
        response: {
          outputSpeech: {
            type: 'PlainText',
            text: 'Entschuldigung, dabei ist ein Fehler aufgetreten. Versuche es bitte noch einmal.',
          },
          shouldEndSession: true,
        },
      });
    }
  },
};
