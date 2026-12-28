import forge from 'node-forge';
import { ROOT_CERTIFICATES } from './roots.generated.js';

const CERT_URL_HOST = 's3.amazonaws.com';
const CERT_URL_PATH_PREFIX = '/echo.api/';
const CERT_SAN = 'echo-api.amazon.com';
const MAX_CERT_URL_LENGTH = 2048;
const MAX_CERT_CHAIN_BYTES = 100_000;
const MAX_CERT_CHAIN_CERTS = 10;
const CERT_FETCH_TIMEOUT_MS = 3000;
const REQUEST_TOLERANCE_MS = 150_000;
const SKILL_EVENT_TOLERANCE_MS = 3_600_000;
const MAX_SIGNATURE_LENGTH = 4096;
const MAX_CACHED_CHAINS = 10;

const chainCache = new Map();
let defaultTrustState;

export class RequestVerificationError extends Error {
  constructor(message, httpStatus = 400) {
    super(message);
    this.name = 'RequestVerificationError';
    this.httpStatus = httpStatus;
  }
}

function publicKeyId(cert) {
  const key = cert.publicKey;
  if (key && key.n && key.e) {
    return `rsa:${key.n.toString(16)}:${key.e.toString(16)}`;
  }
  return `pem:${forge.pki.publicKeyToPem(key).replace(/\s+/g, '')}`;
}

function createTrustState(roots) {
  const caStore = forge.pki.createCaStore([]);
  const rootsByKey = new Map();

  for (const root of roots || []) {
    try {
      const cert = typeof root === 'string' ? forge.pki.certificateFromPem(root) : root;
      caStore.addCertificate(cert);

      let keyId;
      try {
        keyId = publicKeyId(cert);
      } catch {
        continue;
      }
      const existing = rootsByKey.get(keyId);
      if (existing) existing.push(cert);
      else rootsByKey.set(keyId, [cert]);
    } catch {
      // Some root certificates use algorithms node-forge cannot parse; skip them.
    }
  }

  return { caStore, rootsByKey };
}

function getDefaultTrustState() {
  if (!defaultTrustState) {
    defaultTrustState = createTrustState(ROOT_CERTIFICATES);
  }
  return defaultTrustState;
}

function buildCandidateChains(certs, trustState) {
  const candidates = [certs];

  // Amazon publishes cross-signed chains. When a certificate in the chain has the same
  // subject and public key as a trusted self-signed root, finish the chain with that root.
  for (let index = 1; index < certs.length; index += 1) {
    const cert = certs[index];

    let keyId;
    try {
      keyId = publicKeyId(cert);
    } catch {
      continue;
    }

    const matchingRoots = trustState.rootsByKey.get(keyId) || [];
    for (const root of matchingRoots) {
      if (root.subject.hash !== cert.subject.hash) continue;
      if (!root.isIssuer(root)) continue;
      if (certs.slice(0, index).includes(root)) continue;
      candidates.push([...certs.slice(0, index), root]);
    }
  }

  return candidates;
}

function readHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') {
    return headers.get(name);
  }

  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) {
      return Array.isArray(value) ? value[0] : value;
    }
  }
  return null;
}

export function validateCertChainUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    throw new RequestVerificationError('Missing SignatureCertChainUrl header');
  }

  const value = rawUrl.trim();
  if (!value || value.length > MAX_CERT_URL_LENGTH || value.includes('\\')) {
    throw new RequestVerificationError('Invalid SignatureCertChainUrl header');
  }

  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new RequestVerificationError('Invalid SignatureCertChainUrl header');
  }

  if (parsed.protocol !== 'https:') {
    throw new RequestVerificationError('SignatureCertChainUrl must use https');
  }
  if (parsed.username || parsed.password) {
    throw new RequestVerificationError('SignatureCertChainUrl must not contain credentials');
  }
  if (parsed.hostname.toLowerCase() !== CERT_URL_HOST) {
    throw new RequestVerificationError('SignatureCertChainUrl has an unexpected host');
  }
  if (parsed.port && parsed.port !== '443') {
    throw new RequestVerificationError('SignatureCertChainUrl has an unexpected port');
  }
  if (
    !parsed.pathname.startsWith(CERT_URL_PATH_PREFIX) ||
    parsed.pathname.length <= CERT_URL_PATH_PREFIX.length
  ) {
    throw new RequestVerificationError('SignatureCertChainUrl has an unexpected path');
  }
  if (parsed.hash) {
    throw new RequestVerificationError('SignatureCertChainUrl must not contain a fragment');
  }

  // Rebuild from the validated parts so only s3.amazonaws.com can ever be fetched.
  return `https://${CERT_URL_HOST}${parsed.pathname}${parsed.search}`;
}

function parseCertificateChain(pem) {
  if (typeof pem !== 'string' || pem.length === 0 || pem.length > MAX_CERT_CHAIN_BYTES) {
    throw new RequestVerificationError('Alexa certificate chain has an invalid size');
  }

  const pems = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) || [];
  if (pems.length === 0 || pems.length > MAX_CERT_CHAIN_CERTS) {
    throw new RequestVerificationError('Alexa certificate chain contains no usable certificates');
  }

  try {
    return pems.map((item) => forge.pki.certificateFromPem(item));
  } catch {
    throw new RequestVerificationError('Alexa certificate chain could not be parsed');
  }
}

function validateParsedChain(certs, { now, trustState, allowExpiredCertificate = false }) {
  const leaf = certs[0];

  let notBefore;
  let notAfter;
  try {
    notBefore = new Date(leaf.validity.notBefore).getTime();
    notAfter = new Date(leaf.validity.notAfter).getTime();
  } catch {
    throw new RequestVerificationError('Alexa signing certificate has no valid dates');
  }

  if (!Number.isFinite(notBefore) || !Number.isFinite(notAfter)) {
    throw new RequestVerificationError('Alexa signing certificate has no valid dates');
  }
  if (now < notBefore) {
    throw new RequestVerificationError('Alexa signing certificate is not yet valid');
  }

  const expired = now > notAfter;
  if (expired && !allowExpiredCertificate) {
    throw new RequestVerificationError('Alexa signing certificate is expired');
  }

  let altNames = [];
  try {
    const extension = leaf.getExtension('subjectAltName');
    altNames = Array.isArray(extension?.altNames) ? extension.altNames : [];
  } catch {
    altNames = [];
  }

  const hasExpectedSan = altNames.some(
    (entry) =>
      entry &&
      entry.type === 2 &&
      typeof entry.value === 'string' &&
      entry.value.toLowerCase() === CERT_SAN,
  );
  if (!hasExpectedSan) {
    throw new RequestVerificationError('Alexa signing certificate is not valid for echo-api.amazon.com');
  }

  // If the leaf certificate has expired, Amazon's old chain is still accepted for this
  // private development skill (signature, SAN, issuer chain and constraints are checked).
  // Set REQUIRE_FRESH_ALEXA_CERT=true to disable this fallback.
  const validityCheckDate = expired ? null : new Date(now);
  let chainValid = false;

  for (const candidate of buildCandidateChains(certs, trustState)) {
    try {
      if (forge.pki.verifyCertificateChain(trustState.caStore, candidate, { validityCheckDate })) {
        chainValid = true;
        break;
      }
    } catch {
      // Try the next chain variant.
    }
  }

  if (!chainValid) {
    throw new RequestVerificationError('Alexa certificate chain verification failed');
  }

  return { leaf, expired };
}

async function fetchCertificateChain(certUrl, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CERT_FETCH_TIMEOUT_MS);

  try {
    const response = await fetchImpl(certUrl, {
      method: 'GET',
      redirect: 'error',
      headers: {
        accept: 'application/x-pem-file, text/plain;q=0.9, */*;q=0.1',
      },
      signal: controller.signal,
    });

    if (!response || response.status !== 200) {
      throw new RequestVerificationError(
        `Could not download Alexa certificate (HTTP ${response ? response.status : 'error'})`,
      );
    }

    const pem = await response.text();
    if (typeof pem !== 'string' || pem.length === 0 || pem.length > MAX_CERT_CHAIN_BYTES) {
      throw new RequestVerificationError('Alexa certificate chain has an invalid size');
    }
    return pem;
  } catch (error) {
    if (error instanceof RequestVerificationError) throw error;
    throw new RequestVerificationError('Could not download Alexa certificate');
  } finally {
    clearTimeout(timer);
  }
}

async function getValidatedChain(
  certUrl,
  { fetchImpl, trustState, now, allowExpiredCertificate, useCache },
) {
  if (useCache) {
    const cached = chainCache.get(certUrl);
    if (cached) {
      try {
        const status = validateParsedChain(cached.certs, {
          now,
          trustState,
          allowExpiredCertificate,
        });
        return { certs: cached.certs, ...status, fromCache: true };
      } catch {
        chainCache.delete(certUrl);
      }
    }
  }

  const pem = await fetchCertificateChain(certUrl, fetchImpl);
  const certs = parseCertificateChain(pem);
  const status = validateParsedChain(certs, { now, trustState, allowExpiredCertificate });

  if (useCache) {
    if (chainCache.size >= MAX_CACHED_CHAINS) {
      chainCache.clear();
    }
    chainCache.set(certUrl, { certs });
  }

  return { certs, ...status, fromCache: false };
}

function verifyBodySignature(leaf, signatureBase64, rawBody) {
  if (typeof signatureBase64 !== 'string') {
    throw new RequestVerificationError('Missing Signature-256 header');
  }

  const normalized = signatureBase64.trim().replace(/\s+/g, '');
  if (
    !normalized ||
    normalized.length > MAX_SIGNATURE_LENGTH ||
    normalized.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)
  ) {
    throw new RequestVerificationError('Invalid Signature-256 header');
  }

  let signatureBytes;
  try {
    signatureBytes = forge.util.decode64(normalized);
  } catch {
    throw new RequestVerificationError('Invalid Signature-256 header');
  }

  const digest = forge.md.sha256.create();
  digest.update(rawBody, 'utf8');

  let verified = false;
  try {
    verified = leaf.publicKey.verify(digest.digest().bytes(), signatureBytes);
  } catch {
    verified = false;
  }

  if (!verified) {
    throw new RequestVerificationError('Request signature does not match the request body');
  }
}

function parseAndCheckEnvelope(rawBody, { now, skillId }) {
  let envelope;
  try {
    envelope = JSON.parse(rawBody);
  } catch {
    throw new RequestVerificationError('Request body is not valid JSON');
  }

  if (!envelope || typeof envelope !== 'object' || !envelope.request || typeof envelope.request !== 'object') {
    throw new RequestVerificationError('Request body is not an Alexa request');
  }

  const timestamp = envelope.request.timestamp;
  const parsedTimestamp = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
  if (!Number.isFinite(parsedTimestamp)) {
    throw new RequestVerificationError('Request timestamp is missing or invalid');
  }

  const requestType = envelope.request.type;
  const maxAge =
    typeof requestType === 'string' && requestType.startsWith('AlexaSkillEvent.')
      ? SKILL_EVENT_TOLERANCE_MS
      : REQUEST_TOLERANCE_MS;

  if (parsedTimestamp - now > REQUEST_TOLERANCE_MS || now - parsedTimestamp > maxAge) {
    throw new RequestVerificationError('Request timestamp is outside the allowed time window');
  }

  if (typeof skillId === 'string' && skillId.trim() !== '') {
    const applicationId =
      envelope?.context?.System?.application?.applicationId ??
      envelope?.session?.application?.applicationId;
    if (applicationId !== skillId.trim()) {
      throw new RequestVerificationError('Request is for a different Alexa skill', 403);
    }
  }

  return envelope;
}

/**
 * Verify an incoming Alexa web-service request and return the parsed request envelope.
 *
 * Set allowExpiredCertificate to true for private development skills if Amazon still signs
 * with its old S3 certificate. The signature, SAN, issuer chain and constraints are still checked.
 */
export async function verifyAlexaRequest({
  rawBody,
  headers,
  skillId = '',
  fetchImpl = globalThis.fetch,
  roots,
  now = Date.now(),
  allowExpiredCertificate = false,
} = {}) {
  if (typeof rawBody !== 'string' || rawBody.length === 0) {
    throw new RequestVerificationError('Request body is empty');
  }
  if (typeof fetchImpl !== 'function') {
    throw new RequestVerificationError('Certificate download is not available');
  }

  const certUrlHeader = readHeader(headers, 'SignatureCertChainUrl');
  const signature = readHeader(headers, 'Signature-256');
  if (!certUrlHeader) {
    throw new RequestVerificationError('Missing SignatureCertChainUrl header');
  }
  if (!signature) {
    throw new RequestVerificationError('Missing Signature-256 header');
  }

  const certUrl = validateCertChainUrl(certUrlHeader);
  const customRoots = roots !== undefined;
  const trustState = customRoots ? createTrustState(roots) : getDefaultTrustState();
  const useCache = !customRoots && fetchImpl === globalThis.fetch;

  const chainOptions = { fetchImpl, trustState, now, allowExpiredCertificate, useCache };
  const validated = await getValidatedChain(certUrl, chainOptions);

  try {
    verifyBodySignature(validated.leaf, signature, rawBody);
  } catch (error) {
    const isSignatureMismatch =
      error instanceof RequestVerificationError &&
      error.message === 'Request signature does not match the request body';

    if (!validated.fromCache || !isSignatureMismatch) throw error;

    // The certificate at this URL may have been rotated. Fetch it once more and retry.
    chainCache.delete(certUrl);
    const refreshed = await getValidatedChain(certUrl, chainOptions);
    verifyBodySignature(refreshed.leaf, signature, rawBody);
  }

  return parseAndCheckEnvelope(rawBody, { now, skillId });
}
