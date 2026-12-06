const STOP_WORDS = new Set(
  `a an the and or but if then else for to of in on at by with from as is are was were be been being
   this that these those it its into about over under than too very can could should would will just not
   no yes do does did done has have had i you he she we they me my your our their them us also more most
   some any all each other such only own same so up down out off again further once here there when where
   why how what which who whom whose`
    .split(/\s+/)
    .filter(Boolean)
);

const GENERIC_WORDS = new Set(
  `oke ok okay lanjut lanjutkan gas yes no ya tidak sip mantap bagus good next continue done selesai
   thanks makasih terima kasih halo hi hello test tes coba tolong please`
    .split(/\s+/)
    .filter(Boolean)
);

const TOOL_WORDS = new Set(
  `tool edit read write grep glob list webfetch shell bash task failed failure error success completed`
    .split(/\s+/)
    .filter(Boolean)
);

const TOOL_PREFIX_PATTERN =
  /^(?:tool\s+)?(?:edit|read|write|grep|glob|list|webfetch|shell|bash|task)\s+(?:failed|failure|error|success|completed)\s*[:\-]?\s*/;

const LEADING_FILLER_PATTERN = /^(?:oke|ok|okay|bagus|sip|ya|yes|yup)\s+/;

export const DEFAULT_SIMILARITY_THRESHOLD = 0.9;
export const DEFAULT_MIN_QUALITY = 0.25;

export function normalizeText(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function tokenSet(value) {
  return new Set(
    normalizeText(value)
      .split(/\s+/)
      .filter((word) => word.length >= 3 && !STOP_WORDS.has(word))
  );
}

export function jaccardSimilarity(left, right) {
  if (!left.size || !right.size) return 0;

  let intersection = 0;

  for (const value of left) {
    if (right.has(value)) intersection++;
  }

  const union = left.size + right.size - intersection;

  return union ? intersection / union : 0;
}

export function containmentSimilarity(left, right) {
  if (!left.size || !right.size) return 0;

  const small = left.size <= right.size ? left : right;
  const large = left.size <= right.size ? right : left;

  let intersection = 0;

  for (const value of small) {
    if (large.has(value)) intersection++;
  }

  return intersection / small.size;
}

export function contentSimilarity(left, right) {
  return Math.max(
    jaccardSimilarity(left, right),
    containmentSimilarity(left, right)
  );
}

function stripGenericPrefixes(value) {
  let text = normalizeText(value);

  for (let guard = 0; guard < 4; guard++) {
    const next = text
      .replace(TOOL_PREFIX_PATTERN, "")
      .replace(LEADING_FILLER_PATTERN, "")
      .trim();

    if (next === text) break;

    text = next;
  }

  return text;
}

export function isGenericMemory(title, content) {
  const text = stripGenericPrefixes(content);

  if (!text || text.length < 24) return true;

  const informative = [...tokenSet(text)].filter(
    (word) => !GENERIC_WORDS.has(word) && !TOOL_WORDS.has(word)
  );

  if (informative.length <= 2) return true;

  const titleText = stripGenericPrefixes(title);
  const titleInformative = [...tokenSet(titleText)].filter(
    (word) => !GENERIC_WORDS.has(word) && !TOOL_WORDS.has(word)
  );

  return titleText.length > 0 && titleInformative.length <= 1;
}

export function buildMemoryProfile(memory) {
  const content = String(memory?.content ?? "");
  const title = String(memory?.title ?? "");

  return {
    ...memory,
    tokens: tokenSet(content),
    titleTokens: tokenSet(title),
    generic: isGenericMemory(title, content),
  };
}

export function memorySimilarity(left, right) {
  if (!left || !right) return 0;

  if (
    left.projectId &&
    right.projectId &&
    String(left.projectId) !== String(right.projectId)
  ) {
    return 0;
  }

  const content = contentSimilarity(left.tokens, right.tokens);
  const title = jaccardSimilarity(left.titleTokens, right.titleTokens);
  const category = left.category === right.category ? 1 : 0;

  return 0.55 * content + 0.3 * title + 0.15 * category;
}

export function isNearDuplicate(left, right, threshold = DEFAULT_SIMILARITY_THRESHOLD) {
  if (!left || !right) return false;

  if (
    left.projectId &&
    right.projectId &&
    String(left.projectId) !== String(right.projectId)
  ) {
    return false;
  }

  const content = contentSimilarity(left.tokens, right.tokens);

  // Cheap gate: unrelated content cannot be a near-duplicate.
  if (content < 0.6) return false;

  return memorySimilarity(left, right) >= threshold;
}

export function qualityScore(memory) {
  const content = String(memory?.content ?? "");
  const title = String(memory?.title ?? "");
  const tokens = memory?.tokens ?? tokenSet(content);
  const sources = Math.max(0, Number(memory?.sourceCount ?? memory?.sources ?? 0));
  const confidence = Math.max(0, Math.min(1, Number(memory?.confidence ?? 0.5)));
  const importance = Math.max(1, Math.min(5, Number(memory?.importance ?? 3)));
  const verification = memory?.verification ?? memory?.metadata?.verification ?? null;
  const generic = memory?.generic ?? isGenericMemory(title, content);

  let score = 0.2;

  if (verification === "user_stated") score += 0.15;
  else if (verification === "tool_observed") score += 0.1;

  score += Math.min(1, tokens.size / 40) * 0.25;
  score += (importance / 5) * 0.15;
  score += confidence * 0.15;
  score += Math.min(1, sources / 3) * 0.1;

  if (generic) score -= 0.3;

  return Math.max(0, Math.min(1, score));
}

export function chooseCanonical(memories) {
  return [...memories].sort((left, right) => {
    const quality = qualityScore(right) - qualityScore(left);

    if (quality !== 0) return quality;

    const sources =
      Number(right.sourceCount ?? right.sources ?? 0) -
      Number(left.sourceCount ?? left.sources ?? 0);

    if (sources !== 0) return sources;

    const length = String(right.content ?? "").length - String(left.content ?? "").length;

    if (length !== 0) return length;

    return Number(left.id ?? 0) - Number(right.id ?? 0);
  })[0];
}
