const TAVILY_ENDPOINT = 'https://api.tavily.com/search';

export const DEFAULT_SEARCH_TIMEOUT_MS = 6000;
export const MAX_SPEECH_LENGTH = 700;
export const MAX_RESULTS = 5;

export class SearchError extends Error {
  constructor(code, message, { status, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'SearchError';
    this.code = code;
    this.status = status;
  }
}

export function buildTavilyRequest(query, { locale = 'de-DE', answerDetail = 'basic' } = {}) {
  const languageCode = typeof locale === 'string' ? locale.slice(0, 2).toLowerCase() : 'de';
  const language = languageCode === 'en' ? 'en' : 'de';
  const body = {
    query,
    topic: 'general',
    search_depth: 'basic',
    max_results: MAX_RESULTS,
    chunks_per_source: 1,
    include_answer: answerDetail === 'advanced' ? 'advanced' : 'basic',
    safe_search: true,
    language,
  };

  if (language === 'de') {
    body.country = 'germany';
  }

  return body;
}

export async function searchWeb(
  query,
  {
    apiKey,
    locale = 'de-DE',
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_SEARCH_TIMEOUT_MS,
    answerDetail = 'basic',
  } = {},
) {
  if (typeof apiKey !== 'string' || apiKey.trim() === '') {
    throw new SearchError('not_configured', 'TAVILY_API_KEY is not configured');
  }
  if (typeof fetchImpl !== 'function') {
    throw new SearchError('network', 'fetch is not available');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response;
  try {
    response = await fetchImpl(TAVILY_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey.trim()}`,
      },
      body: JSON.stringify(buildTavilyRequest(query, { locale, answerDetail })),
      signal: controller.signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError' || controller.signal.aborted) {
      throw new SearchError('timeout', `Search timed out after ${timeoutMs} ms`, { cause: error });
    }
    throw new SearchError('network', `Search request failed: ${error?.message || 'network error'}`, { cause: error });
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    let detail = '';
    try {
      const payload = await response.json();
      const raw = payload?.detail?.error ?? payload?.detail ?? payload?.error?.message ?? payload?.error;
      if (typeof raw === 'string') {
        detail = raw.slice(0, 200);
      }
    } catch {
      // The status code is enough to map the error.
    }

    const status = response.status;
    let code = 'http_error';
    if (status === 401 || status === 403) code = 'unauthorized';
    else if (status === 429) code = 'rate_limited';
    else if (status === 432 || status === 433) code = 'quota';
    else if (status === 434) code = 'busy';
    else if (status >= 500) code = 'unavailable';
    else if (status === 400 || status === 422) code = 'bad_request';

    throw new SearchError(
      code,
      `Tavily returned HTTP ${status}${detail ? `: ${detail}` : ''}`,
      { status },
    );
  }

  let payload;
  try {
    payload = await response.json();
  } catch (error) {
    throw new SearchError('bad_response', 'Search response is not valid JSON', { cause: error });
  }

  const results = Array.isArray(payload?.results)
    ? payload.results
        .filter((item) => item && typeof item === 'object' && typeof item.url === 'string')
        .slice(0, MAX_RESULTS)
    : [];
  const answer = typeof payload?.answer === 'string' ? payload.answer : '';

  return { query, answer, results };
}

export function cleanText(input) {
  if (typeof input !== 'string') return '';

  let text = input
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\((?:https?:\/\/|\/)[^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/<\/?[a-zA-Z][^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, ' und ')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/`/g, '')
    .replace(/\*\*|__/g, '')
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=$|[\s).,;:!?])/g, '$1$2')
    .replace(/(^|[\s(])_([^_\n]+)_(?=$|[\s).,;:!?])/g, '$1$2')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+•]\s+/gm, '')
    .replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/\[\s*\d+(?:\s*[,–-]\s*\d+)*\s*\]/g, '')
    .replace(/【[^】]*】/g, '');

  text = text
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .trim();

  return text;
}

export function truncateForSpeech(text, maxLength = MAX_SPEECH_LENGTH) {
  if (typeof text !== 'string') return '';
  if (text.length <= maxLength) return text;

  const slice = text.slice(0, maxLength).trimEnd();
  const sentenceEnds = [...slice.matchAll(/[.!?](?=\s|$)/g)];
  if (sentenceEnds.length > 0) {
    const cutIndex = sentenceEnds[sentenceEnds.length - 1].index + 1;
    if (cutIndex >= Math.floor(maxLength * 0.45)) {
      return slice.slice(0, cutIndex).trim();
    }
  }

  const lastSpace = slice.lastIndexOf(' ');
  const base = (lastSpace > 0 ? slice.slice(0, lastSpace) : slice).replace(/[\s,;:\-–—]+$/, '');
  return `${base}…`;
}

export function buildSpokenAnswer(result, { maxLength = MAX_SPEECH_LENGTH } = {}) {
  const directAnswer = cleanText(result?.answer || '');
  if (directAnswer) {
    return truncateForSpeech(directAnswer, maxLength);
  }

  const results = Array.isArray(result?.results) ? result.results : [];
  for (const item of results) {
    const snippet = cleanText(item?.content || '');
    if (snippet.length >= 40) {
      return truncateForSpeech(snippet, maxLength);
    }
  }

  return '';
}

export function buildCard(query, spokenAnswer, results) {
  const sourceLines = (Array.isArray(results) ? results : [])
    .slice(0, 3)
    .map((item) => {
      const title = cleanText(item?.title || '').slice(0, 120) || 'Quelle';
      const url = typeof item?.url === 'string' && /^https?:\/\//i.test(item.url)
        ? item.url.slice(0, 300)
        : '';
      return url ? `${title}\n${url}` : title;
    })
    .filter(Boolean);

  const parts = [truncateForSpeech(cleanText(spokenAnswer), 1500)];
  if (sourceLines.length > 0) {
    parts.push(`Quellen:\n${sourceLines.map((line, index) => `${index + 1}. ${line}`).join('\n')}`);
  }

  const safeQuery = cleanText(query).slice(0, 70) || 'Ergebnis';

  return {
    type: 'Standard',
    title: `Internetsuche: ${safeQuery}`,
    text: parts.join('\n\n').slice(0, 7500),
  };
}
