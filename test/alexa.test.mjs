import test from 'node:test';
import assert from 'node:assert/strict';
import { handleAlexaRequest, normalizeQuery } from '../src/alexa.js';
import { SearchError } from '../src/search.js';

function intentRequest(name, query, { locale = 'de-DE', slots } = {}) {
  const request = {
    type: 'IntentRequest',
    requestId: 'amzn1.echo-api.request.test',
    timestamp: '2026-12-28T12:00:00Z',
    intent: { name },
  };
  if (locale !== undefined) request.locale = locale;
  if (slots !== undefined) {
    request.intent.slots = slots;
  } else if (query !== undefined) {
    request.intent.slots = { query: { name: 'query', value: query } };
  }
  return { version: '1.0', request };
}

function searchReturning(result) {
  const calls = [];
  const search = async (query, options) => {
    calls.push({ query, options });
    return result;
  };
  search.calls = calls;
  return search;
}

function speech(response) {
  return response.response.outputSpeech?.text;
}

const SAMPLE_RESULT = {
  answer: '**Berlin** ist die Hauptstadt von Deutschland und hat rund 3,8 Millionen Einwohner.',
  results: [
    {
      title: 'Berlin – Wikipedia',
      url: 'https://de.wikipedia.org/wiki/Berlin',
      content: 'Berlin ist die Hauptstadt der Bundesrepublik Deutschland.',
    },
  ],
};

test('normalizeQuery trims control characters and punctuation', () => {
  assert.equal(normalizeQuery('  Hauptstadt von\tAustralien?  '), 'Hauptstadt von Australien');
  assert.equal(normalizeQuery('...Was ist das...'), 'Was ist das');
  assert.equal(normalizeQuery('a\u0000b\nc'), 'a b c');
  assert.equal(normalizeQuery(undefined), '');
  assert.equal(normalizeQuery(123), '');
  assert.equal(normalizeQuery('x'.repeat(600)).length, 400);
});

test('LaunchRequest asks for a search query and keeps the session open', async () => {
  const response = await handleAlexaRequest({ request: { type: 'LaunchRequest', locale: 'de-DE' } });

  assert.equal(response.version, '1.0');
  assert.match(speech(response), /Willkommen bei der Internetsuche/);
  assert.match(speech(response), /Wonach soll ich suchen\?/);
  assert.equal(response.response.reprompt.outputSpeech.text, 'Wonach soll ich suchen?');
  assert.equal(response.response.shouldEndSession, false);
  assert.equal(response.response.card, undefined);
});

test('SearchIntent answers with a cleaned answer, card, sources and reprompt', async () => {
  const search = searchReturning(SAMPLE_RESULT);
  const response = await handleAlexaRequest(intentRequest('SearchIntent', '  Hauptstadt von Deutschland?  '), {
    search,
    tavilyApiKey: 'tvly-secret-key',
    answerDetail: 'advanced',
    searchTimeoutMs: 1234,
  });

  assert.equal(search.calls.length, 1);
  assert.equal(search.calls[0].query, 'Hauptstadt von Deutschland');
  assert.equal(search.calls[0].options.apiKey, 'tvly-secret-key');
  assert.equal(search.calls[0].options.locale, 'de-DE');
  assert.equal(search.calls[0].options.answerDetail, 'advanced');
  assert.equal(search.calls[0].options.timeoutMs, 1234);

  assert.equal(
    speech(response),
    'Berlin ist die Hauptstadt von Deutschland und hat rund 3,8 Millionen Einwohner.',
  );
  assert.equal(response.response.shouldEndSession, false);
  assert.match(response.response.reprompt.outputSpeech.text, /Suche nach dem Wetter in Berlin/);
  assert.equal(response.response.card.type, 'Standard');
  assert.equal(response.response.card.title, 'Internetsuche: Hauptstadt von Deutschland');
  assert.ok(response.response.card.text.includes('Quellen:'));
  assert.ok(response.response.card.text.includes('https://de.wikipedia.org/wiki/Berlin'));
  assert.ok(!response.response.outputSpeech.text.includes('**'));
});

test('SearchIntent uses default locale and threads fetch options to searchWeb', async () => {
  const fetchCalls = [];
  const fetchImpl = async (url, init) => {
    fetchCalls.push({ url, init });
    return {
      ok: true,
      status: 200,
      json: async () => ({ answer: 'Eine Testantwort.', results: [] }),
    };
  };

  const response = await handleAlexaRequest(intentRequest('SearchIntent', 'Testfrage', { locale: undefined }), {
    tavilyApiKey: 'tvly-test',
    fetchImpl,
    answerDetail: 'basic',
    searchTimeoutMs: 5000,
  });

  assert.equal(speech(response), 'Eine Testantwort.');
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, 'https://api.tavily.com/search');
  assert.equal(fetchCalls[0].init.headers.Authorization, 'Bearer tvly-test');
  assert.equal(JSON.parse(fetchCalls[0].init.body).query, 'Testfrage');
});

test('SearchIntent asks again when the query slot is missing or empty', async () => {
  const search = searchReturning(SAMPLE_RESULT);

  for (const request of [
    intentRequest('SearchIntent'),
    intentRequest('SearchIntent', '   '),
    intentRequest('SearchIntent', '???'),
    intentRequest('SearchIntent', undefined, { slots: {} }),
  ]) {
    const response = await handleAlexaRequest(request, { search });
    assert.equal(speech(response), 'Wonach soll ich suchen?');
    assert.equal(response.response.shouldEndSession, false);
  }

  assert.equal(search.calls.length, 0);
});

test('SearchIntent falls back to snippets and handles empty results', async () => {
  const snippet = 'Berlin ist die Hauptstadt der Bundesrepublik Deutschland und ein eigenes Bundesland.';
  const snippetSearch = searchReturning({
    answer: '',
    results: [{ content: 'Kurz.' }, { content: snippet }],
  });
  const snippetResponse = await handleAlexaRequest(intentRequest('SearchIntent', 'Berlin'), {
    search: snippetSearch,
  });
  assert.equal(speech(snippetResponse), snippet);
  assert.equal(snippetResponse.response.shouldEndSession, false);

  const nothingSearch = searchReturning({ answer: '   ', results: [] });
  const nothingResponse = await handleAlexaRequest(intentRequest('SearchIntent', 'Unbekanntes Nischenthema'), {
    search: nothingSearch,
  });
  assert.match(speech(nothingResponse), /nichts gefunden/);
  assert.equal(nothingResponse.response.shouldEndSession, false);
  assert.ok(nothingResponse.response.reprompt.outputSpeech.text.length > 0);
  assert.equal(nothingResponse.response.card, undefined);
});

test('SearchIntent maps search errors to German prompts without leaking secrets or queries', async () => {
  const cases = [
    ['not_configured', /Tavily API Schlüssel/, true],
    ['unauthorized', /abgelehnt/, true],
    ['quota', /Suchkontingent/, true],
    ['rate_limited', /ausgelastet/, false],
    ['timeout', /zu lange gedauert/, false],
    ['network', /nicht abschließen/, false],
    ['unavailable', /nicht abschließen/, false],
    ['bad_response', /nicht abschließen/, false],
    ['busy', /nicht abschließen/, false],
    ['http_error', /Fehler aufgetreten/, false],
  ];

  for (const [code, pattern, endsSession] of cases) {
    const logs = [];
    const search = async () => {
      throw new SearchError(code, 'internal details tvly-secret-key', { status: 500 });
    };
    const response = await handleAlexaRequest(
      intentRequest('SearchIntent', 'Geheime Suchanfrage'),
      { search, logger: { warn: (...args) => logs.push(args) } },
    );

    assert.match(speech(response), pattern, code);
    assert.equal(response.response.shouldEndSession, endsSession, code);
    if (endsSession) {
      assert.equal(response.response.reprompt, undefined, code);
    } else {
      assert.ok(response.response.reprompt.outputSpeech.text.length > 0, code);
    }
    assert.ok(!speech(response).includes('tvly-secret-key'), code);
    assert.ok(!speech(response).includes('interne'), code);
    assert.ok(!JSON.stringify(logs).includes('tvly-secret-key'), code);
    assert.ok(!JSON.stringify(logs).includes('Geheime Suchanfrage'), code);
  }
});

test('SearchIntent handles unexpected errors with a generic message', async () => {
  const logs = [];
  const response = await handleAlexaRequest(intentRequest('SearchIntent', 'Test'), {
    search: async () => {
      throw new Error('unexpected failure tvly-secret-key');
    },
    logger: { warn: (...args) => logs.push(args) },
  });

  assert.match(speech(response), /Fehler aufgetreten/);
  assert.equal(response.response.shouldEndSession, false);
  assert.ok(!JSON.stringify(logs).includes('tvly-secret-key'));
});

test('built-in intents and GoodbyeIntent return German responses', async () => {
  for (const name of [
    'AMAZON.StopIntent',
    'AMAZON.CancelIntent',
    'AMAZON.NavigateHomeIntent',
    'GoodbyeIntent',
    'AMAZON.NoIntent',
  ]) {
    const response = await handleAlexaRequest(intentRequest(name));
    assert.equal(speech(response), 'Bis bald.', name);
    assert.equal(response.response.shouldEndSession, true, name);
  }

  const help = await handleAlexaRequest(intentRequest('AMAZON.HelpIntent'));
  assert.match(speech(help), /Sag mir einfach deine Frage/);
  assert.equal(help.response.shouldEndSession, false);
  assert.ok(help.response.reprompt.outputSpeech.text.length > 0);

  const yes = await handleAlexaRequest(intentRequest('AMAZON.YesIntent'));
  assert.match(speech(yes), /Wonach möchtest du suchen\?/);
  assert.equal(yes.response.shouldEndSession, false);

  for (const name of ['AMAZON.FallbackIntent', 'UnbekannterIntent']) {
    const response = await handleAlexaRequest(intentRequest(name));
    assert.match(speech(response), /nicht verstanden/, name);
    assert.equal(response.response.shouldEndSession, false, name);
    assert.ok(response.response.reprompt.outputSpeech.text.length > 0, name);
  }
});

test('other request types and malformed envelopes return an empty Alexa response', async () => {
  for (const envelope of [
    null,
    undefined,
    {},
    { request: null },
    { request: { type: 'SessionEndedRequest' } },
    { request: { type: 'System.ExceptionEncountered' } },
    { request: { type: 'AlexaSkillEvent.SkillEnabled' } },
  ]) {
    const response = await handleAlexaRequest(envelope);
    assert.deepEqual(response, { version: '1.0', response: {} });
  }
});
