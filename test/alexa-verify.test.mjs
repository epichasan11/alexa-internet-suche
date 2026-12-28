import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  RequestVerificationError,
  validateCertChainUrl,
  verifyAlexaRequest,
} from '../src/alexa-verify.js';
import { SKILL_ID, TEST_NOW, createTestPki, makeEnvelope, signBody } from './helpers/pki.mjs';

const pki = createTestPki();
const CERT_URL = 'https://s3.amazonaws.com/echo.api/echo-api-cert-test.pem';

function headersFor(signature, certUrl = CERT_URL) {
  return {
    SignatureCertChainUrl: certUrl,
    'Signature-256': signature,
  };
}

function fetchStub(pem, { status = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { status, text: async () => pem };
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

async function expectReject(promise, { message, httpStatus = 400 } = {}) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof RequestVerificationError, `unexpected error: ${error?.stack || error}`);
    assert.equal(error.httpStatus, httpStatus);
    if (message) assert.match(error.message, message);
    return true;
  });
}

function signedRequest({ now = pki.now, envelope = makeEnvelope(pki.now), privateKey = pki.leafKey } = {}) {
  const rawBody = JSON.stringify(envelope);
  return { rawBody, signature: signBody(rawBody, privateKey) };
}

test('validateCertChainUrl accepts valid Amazon S3 URLs and returns a canonical URL', () => {
  const cases = [
    ['https://s3.amazonaws.com/echo.api/echo-api-cert.pem', 'https://s3.amazonaws.com/echo.api/echo-api-cert.pem'],
    [
      'https://s3.amazonaws.com:443/echo.api/echo-api-cert-12.pem',
      'https://s3.amazonaws.com/echo.api/echo-api-cert-12.pem',
    ],
    [
      '  https://S3.AMAZONAWS.COM/echo.api/echo-api-cert.pem  ',
      'https://s3.amazonaws.com/echo.api/echo-api-cert.pem',
    ],
    [
      'https://s3.amazonaws.com/echo.api/echo-api-cert.pem?versionId=abc',
      'https://s3.amazonaws.com/echo.api/echo-api-cert.pem?versionId=abc',
    ],
  ];

  for (const [input, expected] of cases) {
    assert.equal(validateCertChainUrl(input), expected, input);
  }
});

test('validateCertChainUrl rejects unsafe or unexpected URLs', () => {
  const invalid = [
    undefined,
    null,
    42,
    '',
    'not a url',
    'http://s3.amazonaws.com/echo.api/echo-api-cert.pem',
    'ftp://s3.amazonaws.com/echo.api/echo-api-cert.pem',
    'https://s3.amazonaws.com:8443/echo.api/echo-api-cert.pem',
    'https://s3.amazonaws.com.evil.example/echo.api/echo-api-cert.pem',
    'https://evil.example/echo.api/echo-api-cert.pem',
    'https://user:pass@s3.amazonaws.com/echo.api/echo-api-cert.pem',
    'https://s3.amazonaws.com/echo.api/../evil.pem',
    'https://s3.amazonaws.com/echo.api/%2e%2e/evil.pem',
    'https://s3.amazonaws.com/echo.api/',
    'https://s3.amazonaws.com/echo-api/echo-api-cert.pem',
    'https://s3.amazonaws.com/echo.api/echo-api-cert.pem#fragment',
    'https://s3.amazonaws.com/echo.api\\evil.pem',
    `https://s3.amazonaws.com/echo.api/${'a'.repeat(2100)}.pem`,
  ];

  for (const input of invalid) {
    assert.throws(
      () => validateCertChainUrl(input),
      (error) => error instanceof RequestVerificationError && error.httpStatus === 400,
      String(input),
    );
  }
});

test('verifyAlexaRequest accepts a valid fresh request', async () => {
  const { rawBody, signature } = signedRequest();
  const fetchImpl = fetchStub(pki.validChainPem);

  const envelope = await verifyAlexaRequest({
    rawBody,
    headers: headersFor(signature),
    skillId: SKILL_ID,
    fetchImpl,
    roots: pki.roots,
    now: pki.now,
  });

  assert.equal(envelope.request.type, 'IntentRequest');
  assert.equal(envelope.request.intent.slots.query.value, 'Hauptstadt von Australien');
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].url, CERT_URL);
  assert.equal(fetchImpl.calls[0].init.method, 'GET');
  assert.equal(fetchImpl.calls[0].init.redirect, 'error');
  assert.ok(fetchImpl.calls[0].init.signal instanceof AbortSignal);
});

test('verifyAlexaRequest accepts Headers instances, wrapped signatures and chains without root', async () => {
  const { rawBody, signature } = signedRequest();
  const wrappedSignature = signature.replace(/(.{40})/g, '$1 ');
  const fetchImpl = fetchStub(pki.validChainWithoutRootPem);

  const envelope = await verifyAlexaRequest({
    rawBody,
    headers: new Headers(headersFor(wrappedSignature)),
    skillId: SKILL_ID,
    fetchImpl,
    roots: pki.roots,
    now: pki.now,
  });

  assert.equal(envelope.request.type, 'IntentRequest');
});

test('verifyAlexaRequest rejects expired leaf certificates unless the fallback is enabled', async () => {
  const { rawBody, signature } = signedRequest();
  const base = {
    rawBody,
    headers: headersFor(signature),
    skillId: SKILL_ID,
    now: pki.now,
  };

  await expectReject(
    verifyAlexaRequest({ ...base, fetchImpl: fetchStub(pki.expiredChainPem), roots: pki.roots }),
    { message: /expired/ },
  );

  const accepted = await verifyAlexaRequest({
    ...base,
    fetchImpl: fetchStub(pki.expiredChainPem),
    roots: pki.roots,
    allowExpiredCertificate: true,
  });
  assert.equal(accepted.request.type, 'IntentRequest');

  await expectReject(
    verifyAlexaRequest({
      ...base,
      fetchImpl: fetchStub(pki.expiredChainPem),
      roots: [],
      allowExpiredCertificate: true,
    }),
    { message: /chain verification failed/ },
  );
});

test('verifyAlexaRequest rejects a wrong SAN and a not-yet-valid certificate', async () => {
  const { rawBody, signature } = signedRequest();
  const base = {
    rawBody,
    headers: headersFor(signature),
    skillId: SKILL_ID,
    now: pki.now,
    roots: pki.roots,
    allowExpiredCertificate: true,
  };

  await expectReject(verifyAlexaRequest({ ...base, fetchImpl: fetchStub(pki.wrongSanChainPem) }), {
    message: /echo-api\.amazon\.com/,
  });

  await expectReject(verifyAlexaRequest({ ...base, fetchImpl: fetchStub(pki.futureChainPem) }), {
    message: /not yet valid/,
  });
});

test('verifyAlexaRequest rejects a tampered body, bad signatures and missing headers', async () => {
  const { rawBody, signature } = signedRequest();
  const base = {
    skillId: SKILL_ID,
    now: pki.now,
    roots: pki.roots,
    fetchImpl: fetchStub(pki.validChainPem),
  };

  await expectReject(
    verifyAlexaRequest({ ...base, rawBody: `${rawBody} `, headers: headersFor(signature) }),
    { message: /signature does not match/ },
  );
  await expectReject(
    verifyAlexaRequest({ ...base, rawBody, headers: headersFor('AAAA') }),
    { message: /signature does not match/ },
  );
  await expectReject(
    verifyAlexaRequest({ ...base, rawBody, headers: headersFor('kein base64!') }),
    { message: /Invalid Signature-256/ },
  );
  await expectReject(
    verifyAlexaRequest({ ...base, rawBody, headers: { SignatureCertChainUrl: CERT_URL } }),
    { message: /Missing Signature-256/ },
  );
  await expectReject(
    verifyAlexaRequest({ ...base, rawBody, headers: { 'Signature-256': signature } }),
    { message: /Missing SignatureCertChainUrl/ },
  );
  await expectReject(verifyAlexaRequest({ ...base, rawBody: '', headers: headersFor(signature) }), {
    message: /empty/,
  });
});

test('verifyAlexaRequest enforces the timestamp window', async () => {
  const base = {
    skillId: SKILL_ID,
    roots: pki.roots,
    now: pki.now,
    allowExpiredCertificate: false,
  };

  const stale = signedRequest({
    envelope: makeEnvelope(pki.now, { timestamp: new Date(pki.now - 151_000).toISOString() }),
  });
  await expectReject(
    verifyAlexaRequest({ ...base, ...stale, headers: headersFor(stale.signature), fetchImpl: fetchStub(pki.validChainPem) }),
    { message: /time window/ },
  );

  const future = signedRequest({
    envelope: makeEnvelope(pki.now, { timestamp: new Date(pki.now + 151_000).toISOString() }),
  });
  await expectReject(
    verifyAlexaRequest({ ...base, ...future, headers: headersFor(future.signature), fetchImpl: fetchStub(pki.validChainPem) }),
    { message: /time window/ },
  );

  const fresh = signedRequest({
    envelope: makeEnvelope(pki.now, { timestamp: new Date(pki.now - 149_000).toISOString() }),
  });
  const accepted = await verifyAlexaRequest({
    ...base,
    ...fresh,
    headers: headersFor(fresh.signature),
    fetchImpl: fetchStub(pki.validChainPem),
  });
  assert.equal(accepted.request.type, 'IntentRequest');
});

test('verifyAlexaRequest checks the skill ID when one is configured', async () => {
  const otherSkill = signedRequest({
    envelope: makeEnvelope(pki.now, { applicationId: 'amzn1.ask.skill.some-other-skill' }),
  });
  const base = {
    rawBody: otherSkill.rawBody,
    headers: headersFor(otherSkill.signature),
    now: pki.now,
    roots: pki.roots,
  };

  await expectReject(
    verifyAlexaRequest({ ...base, skillId: SKILL_ID, fetchImpl: fetchStub(pki.validChainPem) }),
    { message: /different Alexa skill/, httpStatus: 403 },
  );

  const unchecked = await verifyAlexaRequest({
    ...base,
    skillId: '',
    fetchImpl: fetchStub(pki.validChainPem),
  });
  assert.equal(unchecked.request.type, 'IntentRequest');
});

test('verifyAlexaRequest rejects failed or unusable certificate downloads', async () => {
  const { rawBody, signature } = signedRequest();
  const base = {
    rawBody,
    headers: headersFor(signature),
    skillId: SKILL_ID,
    now: pki.now,
    roots: pki.roots,
  };

  await expectReject(
    verifyAlexaRequest({ ...base, fetchImpl: fetchStub('denied', { status: 403 }) }),
    { message: /Could not download/ },
  );
  await expectReject(
    verifyAlexaRequest({
      ...base,
      fetchImpl: async () => {
        throw new TypeError('network down');
      },
    }),
    { message: /Could not download/ },
  );
  await expectReject(
    verifyAlexaRequest({ ...base, fetchImpl: fetchStub('not a certificate') }),
    { message: /no usable certificates/ },
  );
  await expectReject(
    verifyAlexaRequest({ ...base, fetchImpl: fetchStub('A'.repeat(100_001)) }),
    { message: /invalid size/ },
  );
});

test('Amazon cert-12 chain validates up to the signature check in expired fallback', async () => {
  const pem = readFileSync(new URL('./fixtures/alexa-cert-2023.pem', import.meta.url), 'utf8');
  const rawBody = JSON.stringify(makeEnvelope(TEST_NOW));
  const base = {
    rawBody,
    headers: headersFor('AAAA', 'https://s3.amazonaws.com/echo.api/echo-api-cert-12.pem'),
    skillId: SKILL_ID,
    fetchImpl: fetchStub(pem),
    now: TEST_NOW,
  };

  await expectReject(verifyAlexaRequest({ ...base, allowExpiredCertificate: false }), {
    message: /expired/,
  });

  // The chain check passes with the embedded roots; only the dummy signature fails.
  await expectReject(verifyAlexaRequest({ ...base, allowExpiredCertificate: true }), {
    message: /signature does not match/,
  });
});

test('Amazon legacy echo-api-cert.pem chain validates up to the signature check in expired fallback', async () => {
  const pem = readFileSync(new URL('./fixtures/alexa-cert-2015.pem', import.meta.url), 'utf8');
  const rawBody = JSON.stringify(makeEnvelope(TEST_NOW));
  const base = {
    rawBody,
    headers: headersFor('AAAA', 'https://s3.amazonaws.com/echo.api/echo-api-cert.pem'),
    skillId: SKILL_ID,
    fetchImpl: fetchStub(pem),
    now: TEST_NOW,
  };

  await expectReject(verifyAlexaRequest({ ...base, allowExpiredCertificate: false }), {
    message: /expired/,
  });

  // The legacy VeriSign G5 root from src/extra-roots.js makes this chain validate.
  await expectReject(verifyAlexaRequest({ ...base, allowExpiredCertificate: true }), {
    message: /signature does not match/,
  });
});
