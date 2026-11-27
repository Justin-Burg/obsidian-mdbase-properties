import assert from "node:assert/strict";
import { test } from "node:test";
import { coerce, describeNumeric, specFromSchema, validate } from "./schema.ts";

test("number range", () => {
  const spec = specFromSchema({ type: "integer", minimum: 1, maximum: 10 })!;
  assert.deepEqual(spec.numeric, { integer: true, min: 1, max: 10, exclusiveMin: undefined, exclusiveMax: undefined, multipleOf: undefined });
  assert.equal(validate(spec, 5), null);
  assert.equal(validate(spec, "7"), null);
  assert.equal(validate(spec, 11), "Must be 1 to 10, whole number");
  assert.equal(validate(spec, 0), "Must be 1 to 10, whole number");
  assert.equal(validate(spec, 2.5), "Must be 1 to 10, whole number");
  assert.equal(validate(spec, "abc"), "Must be a number");
});

test("exclusive bounds and multipleOf", () => {
  const spec = specFromSchema({ type: "number", exclusiveMinimum: 0, multipleOf: 0.1 })!;
  assert.equal(validate(spec, 0), "Must be more than 0, multiple of 0.1");
  assert.equal(validate(spec, 0.3), null);
  assert.equal(validate(spec, 0.25), "Must be more than 0, multiple of 0.1");
});

test("empty values always pass", () => {
  const spec = specFromSchema({ enum: ["a", "b"] })!;
  for (const empty of [null, undefined, "", []]) assert.equal(validate(spec, empty), null);
});

test("enum, also spread over alternatives and nullable", () => {
  assert.deepEqual(specFromSchema({ enum: ["open", "done"], default: "open" })!.enumValues, ["open", "done"]);
  assert.deepEqual(specFromSchema({ oneOf: [{ const: "a" }, { const: "b" }, { type: "null" }] })!.enumValues, ["a", "b"]);
  assert.deepEqual(specFromSchema({ const: "Person" })!.enumValues, ["Person"]);
  const spec = specFromSchema({ enum: ["open", "done"] })!;
  assert.equal(validate(spec, "open"), null);
  assert.equal(validate(spec, "opne"), "Must be one of: open, done");
});

test("enum members keep their type when typed as text", () => {
  const spec = specFromSchema({ enum: [1, 2, 3] })!;
  assert.equal(coerce(spec, "2"), 2);
  assert.equal(coerce(spec, "9"), "9");
  assert.equal(validate(spec, "2"), null);
});

test("nullable type lists and unions", () => {
  assert.equal(specFromSchema({ type: ["string", "null"] }), undefined);
  assert.ok(specFromSchema({ type: ["integer", "null"], minimum: 0 })!.numeric);
  // A union of two string formats is not one input rule.
  assert.equal(specFromSchema({ anyOf: [{ type: "string", format: "date" }, { type: "string", format: "date-time" }] }), undefined);
});

test("minLength 1 alone is not a rule, other text limits are", () => {
  assert.equal(specFromSchema({ type: "string", minLength: 1 }), undefined);
  const spec = specFromSchema({ type: "string", maxLength: 3, pattern: "^[a-z]+$" })!;
  assert.equal(validate(spec, "abc"), null);
  assert.equal(validate(spec, "abcd"), "Must have at most 3 characters");
  assert.equal(validate(spec, "AB"), "Must match ^[a-z]+$");
});

test("list items", () => {
  const spec = specFromSchema({ type: "array", items: { enum: ["x", "y"] } })!;
  assert.deepEqual(spec.items!.enumValues, ["x", "y"]);
  assert.equal(validate(spec, ["x", "y"]), null);
  assert.equal(validate(spec, ["x", "z"]), "z: Must be one of: x, y");
  assert.equal(specFromSchema({ type: "array", items: { type: "string" } }), undefined);
});

test("links go through the supplied checker", () => {
  const spec = { link: { targetTypes: ["person"], mustExist: true } };
  assert.equal(validate(spec, "[[Bob]]"), null);
  assert.equal(validate(spec, "[[Bob]]", (link, value) => `${value} is no ${link.targetTypes[0]}`), "[[Bob]] is no person");
});

test("range descriptions", () => {
  assert.equal(describeNumeric({ integer: false, min: 0 }), "at least 0");
  assert.equal(describeNumeric({ integer: false, max: 5 }), "at most 5");
  assert.equal(describeNumeric({ integer: true }), "whole number");
});

test("describeSpec says what a field accepts", async () => {
  const { describeSpec } = await import("./schema.ts");
  assert.equal(describeSpec({ enumValues: ["open", "done"] }), "One of: open, done");
  assert.equal(describeSpec({ numeric: { integer: true, min: 0 } }), "Number: at least 0, whole number");
  assert.equal(describeSpec({ link: { targetTypes: ["person"], mustExist: true } }), "Link to a person note");
  assert.equal(describeSpec({ items: { link: { targetTypes: ["product"], mustExist: true } } }), "Each item: link to a product note");
  assert.equal(describeSpec({}), undefined);
});
