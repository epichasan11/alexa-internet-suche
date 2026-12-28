import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const modelUrl = new URL('../skill-package/interactionModels/custom/de-DE.json', import.meta.url);
const model = JSON.parse(readFileSync(modelUrl, 'utf8'));
const languageModel = model.interactionModel.languageModel;
const intents = languageModel.intents;
const searchIntent = intents.find((intent) => intent.name === 'SearchIntent');

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sampleRegex(sample) {
  return new RegExp(`^${sample.split('{query}').map(escapeRegex).join('(.+)')}$`);
}

function extractQuery(phrase) {
  for (const intent of intents) {
    for (const sample of intent.samples || []) {
      if (!sample.includes('{query}')) continue;
      const match = sampleRegex(sample).exec(phrase);
      if (match) return { intent: intent.name, sample, query: match[1] };
    }
  }
  return null;
}

test('interaction model uses the German invocation name and required intents', () => {
  assert.equal(languageModel.invocationName, 'internet suche');
  assert.ok(Array.isArray(languageModel.types));

  const names = intents.map((intent) => intent.name);
  for (const required of [
    'SearchIntent',
    'GoodbyeIntent',
    'AMAZON.HelpIntent',
    'AMAZON.StopIntent',
    'AMAZON.CancelIntent',
    'AMAZON.FallbackIntent',
    'AMAZON.YesIntent',
    'AMAZON.NoIntent',
    'AMAZON.NavigateHomeIntent',
  ]) {
    assert.ok(names.includes(required), `missing intent ${required}`);
  }
  assert.equal(new Set(names).size, names.length);
});

test('SearchIntent has exactly one AMAZON.SearchQuery slot named query', () => {
  assert.ok(searchIntent);
  assert.equal(searchIntent.slots.length, 1);
  assert.deepEqual(searchIntent.slots[0], { name: 'query', type: 'AMAZON.SearchQuery' });
  assert.ok(searchIntent.samples.length >= 60);
  assert.equal(new Set(searchIntent.samples).size, searchIntent.samples.length);
});

test('SearchIntent samples are valid carrier phrases', () => {
  const carriers = new Set();

  for (const sample of searchIntent.samples) {
    assert.equal(sample, sample.toLowerCase(), sample);
    assert.ok(!sample.includes('alexa'), sample);
    assert.ok(!sample.includes('internet suche'), sample);
    assert.equal(sample.split('{query}').length - 1, 1, sample);
    assert.ok(!/^(nach|ob)\s/.test(sample), `sample must not start with a connector: ${sample}`);

    const carrier = sample.replace('{query}', '').trim();
    assert.ok(carrier.length > 0, `carrier missing in ${sample}`);
    assert.ok(!carriers.has(carrier), `duplicate carrier ${carrier}`);
    carriers.add(carrier);

    assert.match(sample.replace('{query}', 'test'), sampleRegex(sample), sample);
  }

  assert.ok(carriers.has('der'));
  assert.ok(carriers.has('dem'));
  assert.ok(carriers.has('suche nach'));
  assert.ok(carriers.has('was ist'));
});

test('built-in and goodbye intents do not use the search slot', () => {
  for (const intent of intents) {
    if (intent.name === 'SearchIntent') continue;
    assert.ok(!intent.slots || intent.slots.length === 0, intent.name);
    for (const sample of intent.samples || []) {
      assert.ok(!sample.includes('{query}'), intent.name);
      assert.equal(sample, sample.toLowerCase(), intent.name);
    }
  }

  const goodbye = intents.find((intent) => intent.name === 'GoodbyeIntent');
  assert.ok(goodbye.samples.length >= 4);
});

test('spoken one-shot and open-skill phrases resolve to the right query slot', () => {
  assert.deepEqual(extractQuery('der hauptstadt von australien'), {
    intent: 'SearchIntent',
    sample: 'der {query}',
    query: 'hauptstadt von australien',
  });
  assert.deepEqual(extractQuery('dem wetter in berlin'), {
    intent: 'SearchIntent',
    sample: 'dem {query}',
    query: 'wetter in berlin',
  });
  assert.deepEqual(extractQuery('was ist die hauptstadt von australien'), {
    intent: 'SearchIntent',
    sample: 'was ist {query}',
    query: 'die hauptstadt von australien',
  });
  assert.deepEqual(extractQuery('suche nach dem wetter in berlin'), {
    intent: 'SearchIntent',
    sample: 'suche nach {query}',
    query: 'dem wetter in berlin',
  });
  assert.deepEqual(extractQuery('wie hoch ist der brocken'), {
    intent: 'SearchIntent',
    sample: 'wie hoch ist {query}',
    query: 'der brocken',
  });
  assert.equal(extractQuery('tzschel'), null);
});
