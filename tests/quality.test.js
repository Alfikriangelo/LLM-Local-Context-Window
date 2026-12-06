import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildMemoryProfile,
  chooseCanonical,
  contentSimilarity,
  isGenericMemory,
  isNearDuplicate,
  jaccardSimilarity,
  memorySimilarity,
  qualityScore,
  tokenSet,
} from "../src/memory/quality.js";

function profile(overrides) {
  return buildMemoryProfile({
    id: 1,
    projectId: "project-a",
    category: "issue",
    title: "Upload validation rejects valid files",
    content:
      "The upload endpoint rejects valid image files because the MIME check runs before the extension check.",
    confidence: 0.65,
    importance: 4,
    verification: "user_stated",
    sourceCount: 3,
    ...overrides,
  });
}

test("tokenSet removes stop words and short tokens", () => {
  const tokens = tokenSet("The upload endpoint is not validating the file type");

  assert.equal(tokens.has("the"), false);
  assert.equal(tokens.has("is"), false);
  assert.equal(tokens.has("upload"), true);
  assert.equal(tokens.has("validating"), true);
  assert.equal(tokens.has("file"), true);
});

test("jaccardSimilarity is symmetric and bounded", () => {
  const left = tokenSet("alpha beta gamma");
  const right = tokenSet("beta gamma delta");

  assert.equal(jaccardSimilarity(left, right), 0.5);
  assert.equal(jaccardSimilarity(right, left), 0.5);
  assert.equal(jaccardSimilarity(left, new Set()), 0);
});

test("exact duplicate content is detected as a near-duplicate", () => {
  const left = profile({ id: 1 });
  const right = profile({ id: 2 });

  assert.equal(isNearDuplicate(left, right), true);
  assert.ok(memorySimilarity(left, right) > 0.9);
});

test("subset duplicate content is detected", () => {
  const left = profile({ id: 1 });
  const right = profile({
    id: 2,
    content:
      "The upload endpoint rejects valid image files because the MIME check runs before the extension check. This affects PNG and JPEG uploads.",
  });

  assert.equal(contentSimilarity(left.tokens, right.tokens), 1);
  assert.equal(isNearDuplicate(left, right), true);
});

test("different issues in the same category are not merged", () => {
  const left = profile({ id: 1 });
  const right = profile({
    id: 2,
    title: "Pagination returns duplicate rows",
    content:
      "The pagination query returns duplicate rows because the ORDER BY column is not unique across pages.",
  });

  assert.equal(isNearDuplicate(left, right), false);
});

test("memories from different projects are never duplicates", () => {
  const left = profile({ id: 1, projectId: "project-a" });
  const right = profile({ id: 2, projectId: "project-b" });

  assert.equal(isNearDuplicate(left, right), false);
  assert.equal(memorySimilarity(left, right), 0);
});

test("generic progress text is flagged", () => {
  assert.equal(isGenericMemory("Tool edit failed: lanjutkan", "lanjutkan"), true);
  assert.equal(
    isGenericMemory("Oke lanjut eksekusi", "Tool edit failed: oke lanjut eksekusi"),
    true
  );
  assert.equal(
    isGenericMemory(
      "Upload validation rejects valid files",
      "The upload endpoint rejects valid image files because the MIME check runs before the extension check."
    ),
    false
  );
});

test("quality rewards verified, informative memories", () => {
  const strong = profile({ id: 1 });
  const weak = profile({
    id: 2,
    title: "Tool edit failed: lanjutkan",
    content: "Tool edit failed: lanjutkan",
    verification: "unverified",
    confidence: 0.4,
    importance: 2,
    sourceCount: 1,
  });

  assert.ok(qualityScore(strong) > qualityScore(weak));
  assert.ok(qualityScore(strong) > 0.5);
  assert.ok(qualityScore(weak) < 0.3);
});

test("chooseCanonical prefers the highest-quality memory", () => {
  const weak = profile({
    id: 5,
    title: "Tool read failed: oke",
    content: "Tool read failed: oke",
    verification: "unverified",
    confidence: 0.4,
    importance: 2,
    sourceCount: 1,
  });
  const strong = profile({ id: 9, sourceCount: 4 });
  const canonical = chooseCanonical([weak, strong]);

  assert.equal(canonical.id, 9);
});

test("chooseCanonical breaks ties with source count then content length", () => {
  const short = profile({ id: 1, sourceCount: 2, content: "short content here" });
  const long = profile({
    id: 2,
    sourceCount: 2,
    content: "a much longer content body with more useful detail",
  });

  assert.equal(chooseCanonical([short, long]).id, 2);
});
