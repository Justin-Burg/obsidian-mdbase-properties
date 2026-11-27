import assert from "node:assert/strict";
import { test } from "node:test";
import { frontmatterOf, readField, writeField } from "./typefile.ts";
import { parseTypeDef } from "./types.ts";

const daily = `---
kind: mdbase.type
name: dailyNote
match:
  path_glob: Daily/*.md
schema:
  dialect: json-schema-2020-12
  value:
    type: object
    properties:
      # how the day felt
      Mood:
        type:
          - number
          - 'null'
        minimum: -5
        maximum: 5
      Good:
        type: [array, 'null']
        items:
          type: string
      status:
        enum: [open, done] # no type on purpose
collection:
  links:
    # the project must exist
    projects[]:
      validate_exists: true
x-tasknotes-generator:
  managed_fields:
    - status
---

# DailyNote

Body text.
`;

test("readField reads number, list and text rules", () => {
  assert.deepEqual(readField(daily, "Mood").rule, { kind: "number", integer: false, min: -5, max: 5, step: undefined, values: undefined });
  assert.equal(readField(daily, "Good").rule.kind, "list");
  assert.deepEqual(readField(daily, "status").rule, { kind: "text", values: ["open", "done"] });
  assert.equal(readField(daily, "status").managed, true);
  assert.equal(readField(daily, "Mood").managed, false);
  assert.deepEqual(readField(daily, "Unknown").rule, {});
  assert.equal(readField(daily, "projects").rule.kind, "list");
});

test("writeField changes one field and keeps comments, order and body", () => {
  const out = writeField(daily, "Mood", { kind: "number", integer: true, min: 1, max: 10 });
  assert.match(out, /# how the day felt/);
  assert.match(out, /# no type on purpose/);
  assert.match(out, /# the project must exist/);
  assert.ok(out.endsWith("\n# DailyNote\n\nBody text.\n"));
  assert.deepEqual(readField(out, "Mood").rule, { kind: "number", integer: true, min: 1, max: 10, step: undefined, values: undefined });
  // Still allows an empty property.
  const mood = (frontmatterOf(out) as any).schema.value.properties.Mood;
  assert.deepEqual(mood.type, ["integer", "null"]);
  // Untouched fields are byte-identical.
  assert.ok(out.includes("      Good:\n        type: [array, 'null']\n        items:\n          type: string\n"));
});

test("a rule that does not change anything leaves the file as it is", () => {
  assert.equal(writeField(daily, "Mood", { kind: "number", integer: false, min: -5, max: 5 }), daily);
});

test("allowed values: list items, text, numbers, and removal", () => {
  let out = writeField(daily, "Good", { kind: "list", values: ["Sport", "Sleep"] });
  assert.deepEqual(readField(out, "Good").rule.values, ["Sport", "Sleep"]);
  const spec = parseTypeDef(frontmatterOf(out))!.fields.get("Good");
  assert.deepEqual(spec?.items?.enumValues, ["Sport", "Sleep"]);
  out = writeField(out, "Good", { kind: "list" });
  assert.equal(readField(out, "Good").rule.values, undefined);

  // A new field may be empty, so null is part of its enum.
  out = writeField(daily, "Weather", { kind: "text", values: ["sun", "rain"] });
  const weather = (frontmatterOf(out) as any).schema.value.properties.Weather;
  assert.deepEqual(weather, { type: ["string", "null"], enum: ["sun", "rain", null] });
  assert.deepEqual(parseTypeDef(frontmatterOf(out))!.fields.get("Weather")?.enumValues, ["sun", "rain"]);

  out = writeField(daily, "Mood", { kind: "number", values: [1, 2, 3] });
  assert.deepEqual(readField(out, "Mood").rule.values, [1, 2, 3]);
  assert.equal(readField(out, "Mood").rule.min, undefined);
});

test("link targets are written to collection.links", () => {
  let out = writeField(daily, "projects", { kind: "list", linkType: "project" });
  assert.deepEqual((frontmatterOf(out) as any).collection.links["projects[]"], { validate_exists: true, target_type: "project" });
  out = writeField(out, "projects", { kind: "list" });
  assert.deepEqual((frontmatterOf(out) as any).collection.links["projects[]"], { validate_exists: true });

  out = writeField(daily, "owner", { kind: "text", linkType: "person" });
  assert.deepEqual((frontmatterOf(out) as any).collection.links.owner, { target_type: "person", validate_exists: true });
  assert.equal(readField(out, "owner").rule.linkType, "person");
  out = writeField(out, "owner", { kind: "text" });
  // "The note must exist" stays: it is a rule of its own.
  assert.deepEqual((frontmatterOf(out) as any).collection.links.owner, { validate_exists: true });
});

test("a type file without a schema gets one", () => {
  const bare = "---\nkind: mdbase.type\nname: book\n---\n";
  const out = writeField(bare, "rating", { kind: "number", integer: true, min: 1, max: 5 });
  assert.deepEqual(parseTypeDef(frontmatterOf(out))!.fields.get("rating")?.numeric, {
    integer: true, min: 1, max: 5, exclusiveMin: undefined, exclusiveMax: undefined, multipleOf: undefined,
  });
});
