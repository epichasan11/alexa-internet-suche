import forge from 'node-forge';

export const TEST_NOW = Date.parse('2026-12-28T12:00:00.000Z');
export const SKILL_ID = 'amzn1.ask.skill.11111111-2222-3333-4444-555555555555';

const DAY_MS = 86_400_000;

function createCertificate({
  commonName,
  keyPair,
  issuerCert,
  issuerKey,
  notBefore,
  notAfter,
  isCa = false,
  san = [],
}) {
  const cert = forge.pki.createCertificate();
  cert.publicKey = keyPair.publicKey;
  cert.serialNumber = forge.util.bytesToHex(forge.random.getBytesSync(12));
  cert.validity.notBefore = notBefore;
  cert.validity.notAfter = notAfter;

  const subject = [
    { shortName: 'C', value: 'DE' },
    { shortName: 'O', value: 'Alexa Verify Test' },
    { shortName: 'CN', value: commonName },
  ];
  cert.setSubject(subject);
  cert.setIssuer(issuerCert ? issuerCert.subject.attributes : subject);

  if (isCa) {
    cert.setExtensions([
      { name: 'basicConstraints', cA: true, critical: true },
      { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
      { name: 'subjectKeyIdentifier' },
    ]);
  } else {
    cert.setExtensions([
      { name: 'basicConstraints', cA: false, critical: true },
      { name: 'keyUsage', digitalSignature: true, critical: true },
      {
        name: 'subjectAltName',
        altNames: san.map((value) => ({ type: 2, value })),
      },
    ]);
  }

  cert.sign(issuerKey || keyPair.privateKey, forge.md.sha256.create());
  return cert;
}

export function createTestPki() {
  const now = TEST_NOW;
  const rootKeys = forge.pki.rsa.generateKeyPair(2048);
  const intermediateKeys = forge.pki.rsa.generateKeyPair(2048);
  const leafKeys = forge.pki.rsa.generateKeyPair(2048);

  const rootCert = createCertificate({
    commonName: 'Alexa Verify Test Root CA',
    keyPair: rootKeys,
    notBefore: new Date(now - 365 * DAY_MS),
    notAfter: new Date(now + 3650 * DAY_MS),
    isCa: true,
  });

  const intermediateCert = createCertificate({
    commonName: 'Alexa Verify Test Intermediate CA',
    keyPair: intermediateKeys,
    issuerCert: rootCert,
    issuerKey: rootKeys.privateKey,
    notBefore: new Date(now - 180 * DAY_MS),
    notAfter: new Date(now + 1825 * DAY_MS),
    isCa: true,
  });

  const leaf = (notBefore, notAfter, san = ['echo-api.amazon.com']) =>
    createCertificate({
      commonName: 'echo-api.amazon.com',
      keyPair: leafKeys,
      issuerCert: intermediateCert,
      issuerKey: intermediateKeys.privateKey,
      notBefore,
      notAfter,
      san,
    });

  const validLeaf = leaf(new Date(now - DAY_MS), new Date(now + 30 * DAY_MS));
  const expiredLeaf = leaf(new Date(now - 60 * DAY_MS), new Date(now - 3_600_000));
  const wrongSanLeaf = leaf(new Date(now - DAY_MS), new Date(now + 30 * DAY_MS), ['example.com']);
  const futureLeaf = leaf(new Date(now + 3_600_000), new Date(now + 30 * DAY_MS));

  const rootPem = forge.pki.certificateToPem(rootCert);
  const intermediatePem = forge.pki.certificateToPem(intermediateCert);

  const chainOf = (leafCert, includeRoot = true) => {
    const parts = [forge.pki.certificateToPem(leafCert), intermediatePem];
    if (includeRoot) parts.push(rootPem);
    return parts.join('\n');
  };

  return {
    now,
    roots: [rootPem],
    rootPem,
    leafKey: leafKeys.privateKey,
    validChainPem: chainOf(validLeaf),
    validChainWithoutRootPem: chainOf(validLeaf, false),
    expiredChainPem: chainOf(expiredLeaf),
    wrongSanChainPem: chainOf(wrongSanLeaf),
    futureChainPem: chainOf(futureLeaf),
  };
}

export function signBody(rawBody, privateKey) {
  const digest = forge.md.sha256.create();
  digest.update(rawBody, 'utf8');
  return forge.util.encode64(privateKey.sign(digest));
}

export function makeEnvelope(
  now,
  {
    applicationId = SKILL_ID,
    timestamp = new Date(now).toISOString(),
    requestType = 'IntentRequest',
    query = 'Hauptstadt von Australien',
  } = {},
) {
  const request = {
    type: requestType,
    requestId: 'amzn1.echo-api.request.test-request',
    timestamp,
    locale: 'de-DE',
  };

  if (requestType === 'IntentRequest') {
    request.intent = {
      name: 'SearchIntent',
      slots: {
        query: { name: 'query', value: query },
      },
    };
  }

  return {
    version: '1.0',
    session: {
      new: true,
      sessionId: 'amzn1.echo-api.session.test-session',
      application: { applicationId },
      user: { userId: 'amzn1.ask.account.test-user' },
    },
    context: {
      System: {
        application: { applicationId },
        user: { userId: 'amzn1.ask.account.test-user' },
      },
    },
    request,
  };
}
