import assert from "node:assert/strict";
import { test } from "node:test";
import { containsSecret, scrubSensitiveText } from "../src/memory/redact.js";

test("scrubs prefixed env password", () => {
  const output = scrubSensitiveText(
    "PGPASSWORD=rahasia123 PGDATABASE=sample_db"
  );

  assert.equal(output, "PGPASSWORD=[REDACTED] PGDATABASE=sample_db");
  assert.equal(containsSecret(output), false);
});

test("scrubs api key lists including commas", () => {
  const output = scrubSensitiveText('SERVICE_API_KEYS="key1,key2"');

  assert.equal(output, 'SERVICE_API_KEYS=[REDACTED]');
  assert.equal(containsSecret(output), false);
});

test("scrubs bearer token before generic header", () => {
  const output = scrubSensitiveText("Authorization: Bearer abc.def.ghi");

  assert.equal(containsSecret(output), false);
  assert.equal(output.includes("abc.def.ghi"), false);
});

test("scrubs query string tokens", () => {
  const output = scrubSensitiveText(
    "https://example.test/activate?token=abc123&next=/home"
  );

  assert.equal(
    output,
    "https://example.test/activate?token=[REDACTED]&next=/home"
  );
  assert.equal(containsSecret(output), false);
});

test("keeps already redacted values stable", () => {
  const value = "SERVICE_API_KEY=[REDACTED]";

  assert.equal(scrubSensitiveText(value), value);
  assert.equal(containsSecret(value), false);
});

test("does not flag ordinary prose", () => {
  const value = "Ini secret milik server, bukan kredensial pihak ketiga.";

  assert.equal(containsSecret(value), false);
  assert.equal(scrubSensitiveText(value), value);
});
