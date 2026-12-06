import test from "node:test";
import assert from "node:assert/strict";
import {
  buildBundle,
  combineScore,
  estimateTokens,
  recentScore,
  recencyScore,
} from "../src/memory/searchMemories.js";

const DAY = 86_400_000;

test("estimateTokens approximates four characters per token", () => {
  assert.equal(estimateTokens(""), 0);
  assert.equal(estimateTokens("abcd"), 1);
  assert.equal(estimateTokens("abcde"), 2);
});

test("recencyScore decays over time", () => {
  const now = Date.now();

  assert.equal(recencyScore(new Date(now).toISOString(), now), 1);
  assert.ok(recencyScore(new Date(now - 90 * DAY).toISOString(), now) < 0.4);
  assert.equal(recencyScore(null, now), 0);
  assert.equal(recencyScore("not-a-date", now), 0);
});

test("combineScore rewards stronger matches", () => {
  const now = Date.now();
  const base = {
    importance: 3,
    confidence: 0.6,
    validFrom: new Date(now).toISOString(),
    now,
  };

  const weak = combineScore({ ...base, ftsRank: 0.01 });
  const strong = combineScore({ ...base, ftsRank: 0.2 });
  const important = combineScore({
    ...base,
    ftsRank: 0.2,
    importance: 5,
  });

  assert.ok(strong > weak);
  assert.ok(important > strong);
  assert.ok(strong <= 1);
});

test("recentScore stays within zero and one", () => {
  const score = recentScore({
    importance: 4,
    confidence: 0.65,
    validFrom: new Date().toISOString(),
  });

  assert.ok(score > 0 && score <= 1);
});

test("buildBundle respects the token budget", () => {
  const memories = [
    {
      id: 1,
      title: "Short",
      content: "x".repeat(400),
      category: "issue",
      confidence: 0.65,
      importance: 4,
      score: 0.9,
      sourceCount: 3,
    },
    {
      id: 2,
      title: "Second",
      content: "y".repeat(400),
      category: "issue",
      confidence: 0.65,
      importance: 4,
      score: 0.8,
      sourceCount: 2,
    },
  ];

  const bundle = buildBundle(memories, 60);

  assert.equal(bundle.items.length, 1);
  assert.ok(bundle.totalTokens <= 60);
  assert.equal(bundle.items[0].truncated, true);
  assert.ok(bundle.items[0].content.endsWith("..."));
});

test("buildBundle keeps full content when it fits", () => {
  const bundle = buildBundle(
    [
      {
        id: 1,
        title: "Small",
        content: "short content",
        category: "general",
        confidence: 0.6,
        importance: 3,
        score: 0.5,
        sourceCount: 1,
      },
    ],
    200
  );

  assert.equal(bundle.items.length, 1);
  assert.equal(bundle.items[0].truncated, false);
  assert.equal(bundle.items[0].content, "short content");
});
