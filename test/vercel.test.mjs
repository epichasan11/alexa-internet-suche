import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/index.mjs';

const ENV_KEYS = ['TAVILY_API_KEY', 'ALEXA_SKILL_ID', 'REQUIRE_FRESH_ALEXA_CERT', 'ALEXA_RELAY_URL'];
const RELAY_BASE = 'https://alexa-internet-suche-oqeub7-preview.freebuff.site';

function withEnv(values, fn) {
  const saved = {};
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  Object.assign(process.env, values);
  const realFetch = globalThis.fetch;
  const restore = () => {
    globalThis.fetch = realFetch;
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  };
  return Promise.resolve()
    .then(() => fn((impl) => (globalThis.fetch = impl)))
    .finally(restore);
}

test('direct mode answers from the Worker when TAVILY_API_KEY is set', async () => {
  await withEnv({ TAVILY_API_KEY: 'tvly-test', ALEXA_SKILL_ID: 'amzn1.ask.skill.test' }, async (setFetch) => {
    setFetch(async () => {
      throw new Error('direct mode must not call the relay');
    });

    const health = await handler.fetch(new Request('https://alexa-internet-suche.vercel.app/health'));
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), {
      ok: true,
      service: 'alexa-internetsuche',
      endpoint: '/alexa',
      searchConfigured: true,
      skillIdCheck: true,
      freshCertificatesOnly: false,
    });

    const rejected = await handler.fetch(
      new Request('https://alexa-internet-suche.vercel.app/alexa', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"request":{"type":"LaunchRequest"}}',
      }),
    );
    assert.equal(rejected.status, 400);
  });
});

test('relay mode forwards the Alexa POST with raw body and signature headers', async () => {
  await withEnv({}, async (setFetch) => {
    const calls = [];
    setFetch(async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response(
        JSON.stringify({ version: '1.0', response: { outputSpeech: { type: 'PlainText', text: 'Hallo' } } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const body = '{"request":{"type":"LaunchRequest"}}';
    const response = await handler.fetch(
      new Request('https://alexa-internet-suche.vercel.app/alexa', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'signature-256': 'abc',
          signaturecertchainurl: 'https://s3.amazonaws.com/echo.api/echo-api-cert.pem',
        },
        body,
      }),
    );

    assert.equal(response.status, 200);
    assert.match(await response.text(), /Hallo/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, `${RELAY_BASE}/alexa`);
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.headers.get('signature-256'), 'abc');
    assert.equal(
      calls[0].init.headers.get('signaturecertchainurl'),
      'https://s3.amazonaws.com/echo.api/echo-api-cert.pem',
    );
    assert.equal(calls[0].init.headers.get('content-type'), 'application/json');
    assert.equal(await new Response(calls[0].init.body).text(), body);
  });
});

test('relay mode also forwards POST to the root path', async () => {
  await withEnv({}, async (setFetch) => {
    const urls = [];
    setFetch(async (url) => {
      urls.push(String(url));
      return new Response('{}', { status: 400 });
    });

    const response = await handler.fetch(
      new Request('https://alexa-internet-suche.vercel.app/', { method: 'POST', body: '{}' }),
    );

    assert.equal(response.status, 400);
    assert.deepEqual(urls, [`${RELAY_BASE}/alexa`]);
  });
});

test('relay mode turns a Cloudflare 403 into a spoken error, not unreachable skill', async () => {
  await withEnv({}, async (setFetch) => {
    setFetch(async () => new Response('error code: 1010', { status: 403 }));

    const response = await handler.fetch(
      new Request('https://alexa-internet-suche.vercel.app/alexa', { method: 'POST', body: '{}' }),
    );

    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.version, '1.0');
    assert.match(payload.response.outputSpeech.text, /nicht erreichbar/);
    assert.equal(payload.response.shouldEndSession, false);
  });
});

test('relay mode passes a non-Cloudflare 403 through unchanged', async () => {
  await withEnv({}, async (setFetch) => {
    setFetch(async () => new Response('Bad Request', { status: 403 }));

    const response = await handler.fetch(
      new Request('https://alexa-internet-suche.vercel.app/alexa', { method: 'POST', body: '{}' }),
    );

    assert.equal(response.status, 403);
    assert.equal(await response.text(), 'Bad Request');
  });
});

test('relay mode turns a timeout into a spoken error', async () => {
  await withEnv({}, async (setFetch) => {
    setFetch(async () => {
      const error = new Error('aborted');
      error.name = 'TimeoutError';
      throw error;
    });

    const response = await handler.fetch(
      new Request('https://alexa-internet-suche.vercel.app/alexa', { method: 'POST', body: '{}' }),
    );

    assert.equal(response.status, 200);
    assert.match((await response.json()).response.outputSpeech.text, /nicht erreichbar/);
  });
});

test('relay mode reports the relayed Worker health and status page for the Vercel address', async () => {
  await withEnv({}, async (setFetch) => {
    const upstreamHealth = {
      ok: true,
      service: 'alexa-internetsuche',
      endpoint: '/alexa',
      searchConfigured: true,
      skillIdCheck: true,
      freshCertificatesOnly: false,
    };
    setFetch(async (url) => {
      assert.equal(String(url), `${RELAY_BASE}/health`);
      return new Response(JSON.stringify(upstreamHealth), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const health = await handler.fetch(new Request('https://alexa-internet-suche.vercel.app/health'));
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), upstreamHealth);

    const json = await handler.fetch(
      new Request('https://alexa-internet-suche.vercel.app/?format=json'),
    );
    assert.deepEqual(await json.json(), upstreamHealth);

    const page = await handler.fetch(new Request('https://alexa-internet-suche.vercel.app/'));
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(html.includes('https://alexa-internet-suche.vercel.app/alexa'));
    assert.ok(html.includes('gesetzt – die Suche ist aktiv'));
    assert.ok(html.includes('gesetzt – nur dein Skill wird akzeptiert'));
  });
});

test('relay mode returns 502 JSON for health when the relay is unreachable', async () => {
  await withEnv({}, async (setFetch) => {
    setFetch(async () => {
      throw new Error('network down');
    });

    const response = await handler.fetch(new Request('https://alexa-internet-suche.vercel.app/health'));
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { ok: false, error: 'relay_unreachable' });
  });
});

test('a custom ALEXA_RELAY_URL overrides the relay target and an empty value disables the relay', async () => {
  await withEnv({ ALEXA_RELAY_URL: 'https://relay.example.com/' }, async (setFetch) => {
    const urls = [];
    setFetch(async (url) => {
      urls.push(String(url));
      return new Response('{}', { status: 400 });
    });
    await handler.fetch(
      new Request('https://alexa-internet-suche.vercel.app/alexa', { method: 'POST', body: '{}' }),
    );
    assert.deepEqual(urls, ['https://relay.example.com/alexa']);
  });

  await withEnv({ ALEXA_RELAY_URL: '' }, async (setFetch) => {
    setFetch(async () => {
      throw new Error('relay disabled, no fetch expected');
    });
    const health = await handler.fetch(new Request('https://alexa-internet-suche.vercel.app/health'));
    const payload = await health.json();
    assert.equal(payload.searchConfigured, false);
  });
});
