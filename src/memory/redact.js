const ENV_KEY_PATTERN =
  /(\b[A-Z][A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_KEY|PRIVATE_KEY|ACCESS_KEY|CLIENT_SECRET|CREDENTIAL|KEY)[A-Z0-9_]*\b\s*[:=]\s*)(?!\[REDACTED\])([^\s`]+)/g;

const GENERIC_KEY_PATTERN =
  /(\b(?:authorization|x-adapter-key|x-amz-credential|x-amz-signature|x-amz-security-token|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|private[_-]?key|password|passwd|secret|token)\b\s*[:=]\s*)(?!\[REDACTED\])([^\s,;&`]+)/gi;

const QUERY_PARAM_PATTERN =
  /([?&](?:x-amz-signature|x-amz-credential|x-amz-security-token|signature|token|key|secret|credential|password)=)(?!\[REDACTED\])([^&\s]+)/gi;

const BEARER_PATTERN = /\bBearer\s+(?!\[REDACTED\])[A-Za-z0-9._~+/=-]+/gi;

const KNOWN_TOKEN_PATTERN =
  /\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})\b/g;

export const SECRET_PATTERNS = [
  /\b[A-Z][A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_KEY|PRIVATE_KEY|ACCESS_KEY|CLIENT_SECRET|CREDENTIAL|KEY)[A-Z0-9_]*\b\s*[:=]\s*(?!\[REDACTED\])\S/,
  /\b(?:authorization|x-adapter-key|x-amz-credential|x-amz-signature|x-amz-security-token|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|private[_-]?key|password|passwd|secret|token)\b\s*[:=]\s*(?!\[REDACTED\])\S/i,
  /[?&](?:x-amz-signature|x-amz-credential|x-amz-security-token|signature|token|key|secret|credential|password)=(?!\[REDACTED\])\S/i,
  /\bBearer\s+(?!\[REDACTED\])[A-Za-z0-9._~+/=-]+/i,
  /\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})\b/,
];

export function scrubSensitiveText(value) {
  return String(value ?? "")
    .replace(BEARER_PATTERN, "Bearer [REDACTED]")
    .replace(KNOWN_TOKEN_PATTERN, "[REDACTED]")
    .replace(QUERY_PARAM_PATTERN, "$1[REDACTED]")
    .replace(ENV_KEY_PATTERN, "$1[REDACTED]")
    .replace(GENERIC_KEY_PATTERN, "$1[REDACTED]");
}

export function containsSecret(value) {
  const text = String(value ?? "");

  return SECRET_PATTERNS.some((pattern) =>
    new RegExp(pattern.source, pattern.flags).test(text)
  );
}
