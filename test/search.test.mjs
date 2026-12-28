import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SearchError,
  buildCard,
  buildSpokenAnswer,
  buildTavilyRequest,
  cleanText,
  searchWeb,
  truncateForSpeech,
} from '../src/search.js';

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

test('buildTavilyRequest uses German defaults and caps results', () => {
  assert.deepEqual(buildTavilyRequest('Wetter in Berlin'), {
    query: 'Wetter in Berlin',
    topic: 'general',
    search_depth: 'basic',
    max_results: 5,
    chunks_per_source: 1,
    include_answer: 'basic',
    safe_search: true,
    language: 'de',
    country: 'germany',
  });

  const english = buildTavilyRequest('weather in Berlin', { locale: 'en-US', answerDetail: 'advanced' });
  assert.equal(english.language, 'en');
  assert.equal(english.country, undefined);
  assert.equal(english.include_answer, 'advanced');
  assert.equal(english.search_depth, 'basic');
});

test('searchWeb sends a Tavily request and returns answer plus results', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return jsonResponse({
      answer: 'Berlin ist die Hauptstadt von Deutschland.',
      results: [
        { title: 'Berlin', url: 'https://example.org/berlin', content: 'Berlin ist ein Bundesland.' },
        { title: 'Ohne URL', content: 'Wird verworfen.' },
      ],
    });
  };

  const result = await searchWeb('Hauptstadt von Deutschland', {
    apiKey: '  tvly-test-key  ',
    locale: 'de-DE',
    fetchImpl,
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.tavily.com/search');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer tvly-test-key');
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
  assert.ok(calls[0].init.signal instanceof AbortSignal);

  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.query, 'Hauptstadt von Deutschland');
  assert.equal(body.search_depth, 'basic');
  assert.equal(body.max_results, 5);
  assert.equal(body.include_answer, 'basic');
  assert.equal(body.language, 'de');
  assert.equal(body.country, 'germany');

  assert.equal(result.query, 'Hauptstadt von Deutschland');
  assert.equal(result.answer, 'Berlin ist die Hauptstadt von Deutschland.');
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].url, 'https://example.org/berlin');
});

test('searchWeb limits results to five and tolerates missing fields', async () => {
  const results = Array.from({ length: 8 }, (_, index) => ({
    title: `Quelle ${index}`,
    url: `https://example.org/${index}`,
    content: `Inhalt ${index}`,
  }));
  const fetchImpl = async () => jsonResponse({ results, answer: 42 });

  const result = await searchWeb('Test', { apiKey: 'key', fetchImpl });
  assert.equal(result.results.length, 5);
  assert.equal(result.answer, '');

  const empty = await searchWeb('Test', { apiKey: 'key', fetchImpl: async () => jsonResponse({}) });
  assert.deepEqual(empty.results, []);
  assert.equal(empty.answer, '');
});

test('searchWeb requires an API key without calling fetch', async () => {
  let called = false;
  const fetchImpl = async () => {
    called = true;
    return jsonResponse({});
  };

  await assert.rejects(
    searchWeb('Test', { apiKey: '   ', fetchImpl }),
    (error) => error instanceof SearchError && error.code === 'not_configured',
  );
  assert.equal(called, false);
});

test('searchWeb maps Tavily HTTP errors to stable codes', async () => {
  const cases = [
    [400, 'bad_request'],
    [401, 'unauthorized'],
    [403, 'unauthorized'],
    [429, 'rate_limited'],
    [432, 'quota'],
    [433, 'quota'],
    [434, 'busy'],
    [500, 'unavailable'],
    [503, 'unavailable'],
    [418, 'http_error'],
  ];

  for (const [status, code] of cases) {
    const fetchImpl = async () =>
      jsonResponse({ detail: { error: 'Interner Fehler' } }, status);

    await assert.rejects(
      searchWeb('Test', { apiKey: 'tvly-test-key', fetchImpl }),
      (error) => {
        assert.ok(error instanceof SearchError);
        assert.equal(error.code, code, `HTTP ${status}`);
        assert.equal(error.status, status);
        assert.ok(error.message.includes(`HTTP ${status}`));
        assert.ok(!error.message.includes('tvly-test-key'));
        return true;
      },
    );
  }
});

test('searchWeb maps aborted requests to timeout and network failures to network', async () => {
  const hangingFetch = (url, init) =>
    new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
    });

  await assert.rejects(
    searchWeb('Test', { apiKey: 'key', fetchImpl: hangingFetch, timeoutMs: 20 }),
    (error) => error instanceof SearchError && error.code === 'timeout',
  );

  await assert.rejects(
    searchWeb('Test', {
      apiKey: 'key',
      fetchImpl: async () => {
        throw new TypeError('network down');
      },
    }),
    (error) => error instanceof SearchError && error.code === 'network',
  );
});

test('searchWeb maps invalid JSON to bad_response', async () => {
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => {
      throw new SyntaxError('Unexpected token');
    },
  });

  await assert.rejects(
    searchWeb('Test', { apiKey: 'key', fetchImpl }),
    (error) => error instanceof SearchError && error.code === 'bad_response',
  );
});

test('cleanText removes markdown, URLs, citations and control characters', () => {
  const input = [
    '## Berlin',
    '',
    '**Berlin** ist die [Hauptstadt](https://example.com/berlin) von Deutschland [1].',
    'Mehr Infos: https://example.com und <b>fett</b> &amp; `Code`.',
    '- Punkt eins',
    '- Punkt zwei',
    '',
    '```js',
    'console.log("code block");',
    '```',
    'Quelle 【2†L3】',
  ].join('\n');

  assert.equal(
    cleanText(input),
    'Berlin Berlin ist die Hauptstadt von Deutschland. Mehr Infos: und fett und Code. Punkt eins Punkt zwei Quelle',
  );
  assert.equal(cleanText(null), '');
  assert.equal(cleanText(undefined), '');
  assert.equal(cleanText('   \n\t '), '');
  assert.equal(cleanText('A\u0000B'), 'A B');
});

test('truncateForSpeech keeps short text and prefers sentence boundaries', () => {
  const shortText = 'Kurze Antwort.';
  assert.equal(truncateForSpeech(shortText, 100), shortText);

  const sentences = 'Kurzer erster Satz. Dies ist ein längerer zweiter Satz mit vielen Details.';
  assert.equal(truncateForSpeech(sentences, 30), 'Kurzer erster Satz.');

  const words = `${'A'.repeat(30)} ${'B'.repeat(30)} ${'C'.repeat(30)}`;
  assert.equal(truncateForSpeech(words, 70), `${'A'.repeat(30)} ${'B'.repeat(30)}…`);

  const noSpaces = 'X'.repeat(50);
  const truncated = truncateForSpeech(noSpaces, 20);
  assert.equal(truncated, `${'X'.repeat(20)}…`);
  assert.ok(truncated.length <= 21);
});

test('buildSpokenAnswer prefers the answer, then long snippets, and respects the limit', () => {
  assert.equal(
    buildSpokenAnswer({ answer: '**Berlin** ist die Hauptstadt.', results: [] }),
    'Berlin ist die Hauptstadt.',
  );

  const longSnippet = 'Berlin ist die Hauptstadt der Bundesrepublik Deutschland und ein eigenes Bundesland.';
  assert.equal(
    buildSpokenAnswer({
      answer: '',
      results: [{ content: 'Zu kurz.' }, { content: longSnippet }],
    }),
    longSnippet,
  );

  assert.equal(buildSpokenAnswer({ answer: '', results: [{ content: 'Zu kurz.' }] }), '');
  assert.equal(buildSpokenAnswer(null), '');

  const longAnswer = `${'Wort '.repeat(300)}Ende.`;
  const spoken = buildSpokenAnswer({ answer: longAnswer }, { maxLength: 100 });
  assert.ok(spoken.length <= 101);
  assert.ok(spoken.length > 40);
});

test('buildCard lists at most three safe sources and truncates long content', () => {
  const results = [
    { title: 'Quelle 1', url: 'https://example.org/1' },
    { title: 'Quelle 2', url: 'http://example.org/2' },
    { title: 'Quelle 3', url: 'javascript:alert(1)' },
    { title: 'Quelle 4', url: 'https://example.org/4' },
  ];

  const card = buildCard('<b>Test</b>', 'Eine Antwort.', results);
  assert.equal(card.type, 'Standard');
  assert.equal(card.title, 'Internetsuche: Test');
  assert.ok(card.text.includes('1. Quelle 1\nhttps://example.org/1'));
  assert.ok(card.text.includes('2. Quelle 2\nhttp://example.org/2'));
  assert.ok(card.text.includes('3. Quelle 3'));
  assert.ok(!card.text.includes('Quelle 4'));
  assert.ok(!card.text.includes('javascript:'));
  assert.ok(card.text.length <= 7500);

  const longCard = buildCard('Test', 'X'.repeat(5000), []);
  assert.ok(longCard.text.length <= 7500);
  assert.ok(longCard.text.length > 1000);
});
