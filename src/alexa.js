import {
  SearchError,
  buildCard,
  buildSpokenAnswer,
  searchWeb,
} from './search.js';

const DEFAULT_LOCALE = 'de-DE';
const MAX_QUERY_LENGTH = 400;

const PROMPTS = {
  welcome:
    'Willkommen bei der Internetsuche. Frag mich zum Beispiel: Was ist die Hauptstadt von Australien? Wonach soll ich suchen?',
  launchReprompt: 'Wonach soll ich suchen?',
  help:
    'Sag mir einfach deine Frage. Zum Beispiel: Was ist die Hauptstadt von Australien? Oder: Suche nach dem Wetter in Berlin. Wonach soll ich suchen?',
  askQuery: 'Wonach soll ich suchen?',
  askQueryReprompt: 'Sag zum Beispiel: Suche nach der Hauptstadt von Australien.',
  fallback:
    'Das habe ich nicht verstanden. Frag mich zum Beispiel: Was ist die Hauptstadt von Australien? Wonach soll ich suchen?',
  fallbackReprompt: 'Sag zum Beispiel: Suche nach der Hauptstadt von Australien.',
  afterAnswerReprompt:
    'Wenn du noch etwas suchen möchtest, sag zum Beispiel: Suche nach dem Wetter in Berlin.',
  yes: 'Wonach möchtest du suchen? Sag zum Beispiel: Was ist die Hauptstadt von Australien?',
  yesReprompt: 'Wonach möchtest du suchen?',
  goodbye: 'Bis bald.',
  nothingFound: 'Dazu habe ich leider nichts gefunden. Versuche es bitte mit einer anderen Frage.',
};

function plainSpeech(text) {
  return { type: 'PlainText', text };
}

function emptyResponse() {
  return { version: '1.0', response: {} };
}

function buildResponse({ speech, reprompt, shouldEndSession = false, card }) {
  const response = {};
  if (speech) {
    response.outputSpeech = plainSpeech(speech);
  }
  if (reprompt) {
    response.reprompt = { outputSpeech: plainSpeech(reprompt) };
  }
  if (card) {
    response.card = card;
  }
  response.shouldEndSession = Boolean(shouldEndSession);
  return { version: '1.0', response };
}

export function normalizeQuery(value) {
  if (typeof value !== 'string') return '';

  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[,.;:!?]+/, '')
    .replace(/[,.;:!?]+$/, '')
    .trim()
    .slice(0, MAX_QUERY_LENGTH);
}

function describeSearchError(error) {
  const code = error instanceof SearchError ? error.code : 'unknown';

  switch (code) {
    case 'not_configured':
      return {
        speech:
          'Der Suchdienst ist noch nicht eingerichtet. Bitte hinterlege den Tavily API Schlüssel für die Internetsuche.',
        retry: false,
      };
    case 'unauthorized':
      return {
        speech:
          'Der Suchdienst hat den API Schlüssel abgelehnt. Bitte prüfe den Schlüssel für die Internetsuche.',
        retry: false,
      };
    case 'quota':
      return {
        speech:
          'Das Suchkontingent für diesen Monat ist aufgebraucht. Bitte prüfe dein Tavily Konto.',
        retry: false,
      };
    case 'rate_limited':
      return {
        speech: 'Der Suchdienst ist gerade ausgelastet. Versuche es bitte gleich noch einmal.',
        retry: true,
      };
    case 'timeout':
      return {
        speech: 'Die Suche hat zu lange gedauert. Versuche es bitte gleich noch einmal.',
        retry: true,
      };
    case 'network':
    case 'unavailable':
    case 'bad_response':
    case 'busy':
      return {
        speech: 'Ich konnte die Suche gerade nicht abschließen. Versuche es bitte gleich noch einmal.',
        retry: true,
      };
    default:
      return {
        speech: 'Entschuldigung, bei der Suche ist ein Fehler aufgetreten. Versuche es bitte noch einmal.',
        retry: true,
      };
  }
}

async function handleSearchIntent(request, locale, options) {
  const query = normalizeQuery(request?.intent?.slots?.query?.value);
  if (!query) {
    return buildResponse({
      speech: PROMPTS.askQuery,
      reprompt: PROMPTS.askQueryReprompt,
      shouldEndSession: false,
    });
  }

  const search = typeof options.search === 'function' ? options.search : searchWeb;

  try {
    const result = await search(query, {
      apiKey: options.tavilyApiKey || '',
      locale,
      fetchImpl: options.fetchImpl,
      timeoutMs: options.searchTimeoutMs,
      answerDetail: options.answerDetail || 'basic',
    });

    const spokenAnswer = buildSpokenAnswer(result);
    if (!spokenAnswer) {
      return buildResponse({
        speech: PROMPTS.nothingFound,
        reprompt: PROMPTS.askQueryReprompt,
        shouldEndSession: false,
      });
    }

    return buildResponse({
      speech: spokenAnswer,
      reprompt: PROMPTS.afterAnswerReprompt,
      shouldEndSession: false,
      card: buildCard(query, spokenAnswer, result.results || []),
    });
  } catch (error) {
    const code = error instanceof SearchError ? error.code : 'unknown';
    if (options.logger?.warn) {
      options.logger.warn('[alexa] search failed', { code, status: error?.status });
    }

    const description = describeSearchError(error);
    return buildResponse({
      speech: description.speech,
      reprompt: description.retry ? 'Versuche es bitte gleich noch einmal.' : undefined,
      shouldEndSession: !description.retry,
    });
  }
}

async function handleIntent(request, locale, options) {
  const intentName = request?.intent?.name || '';

  switch (intentName) {
    case 'SearchIntent':
      return handleSearchIntent(request, locale, options);

    case 'AMAZON.HelpIntent':
      return buildResponse({
        speech: PROMPTS.help,
        reprompt: PROMPTS.askQueryReprompt,
        shouldEndSession: false,
      });

    case 'AMAZON.StopIntent':
    case 'AMAZON.CancelIntent':
    case 'AMAZON.NavigateHomeIntent':
    case 'GoodbyeIntent':
      return buildResponse({ speech: PROMPTS.goodbye, shouldEndSession: true });

    case 'AMAZON.NoIntent':
      return buildResponse({ speech: PROMPTS.goodbye, shouldEndSession: true });

    case 'AMAZON.YesIntent':
      return buildResponse({
        speech: PROMPTS.yes,
        reprompt: PROMPTS.yesReprompt,
        shouldEndSession: false,
      });

    case 'AMAZON.FallbackIntent':
    default:
      return buildResponse({
        speech: PROMPTS.fallback,
        reprompt: PROMPTS.fallbackReprompt,
        shouldEndSession: false,
      });
  }
}

export async function handleAlexaRequest(envelope, options = {}) {
  const request = envelope?.request;
  if (!request || typeof request !== 'object' || typeof request.type !== 'string') {
    return emptyResponse();
  }

  const locale = typeof request.locale === 'string' && request.locale ? request.locale : DEFAULT_LOCALE;

  switch (request.type) {
    case 'LaunchRequest':
      return buildResponse({
        speech: PROMPTS.welcome,
        reprompt: PROMPTS.launchReprompt,
        shouldEndSession: false,
      });

    case 'IntentRequest':
      return handleIntent(request, locale, options);

    case 'SessionEndedRequest':
      return emptyResponse();

    default:
      // System.ExceptionEncountered, AlexaSkillEvent.*, AudioPlayer events and similar.
      return emptyResponse();
  }
}
