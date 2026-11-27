import assert from "node:assert/strict";
import { test } from "node:test";
import { parseWikilink } from "./links.ts";

test("wikilinks", () => {
  assert.deepEqual(parseWikilink("[[Bob]]"), { target: "Bob", alias: undefined });
  assert.deepEqual(parseWikilink(" [[Team/Bob#Notes|Robert]] "), { target: "Team/Bob", alias: "Robert" });
  assert.equal(parseWikilink("Bob"), null);
  assert.equal(parseWikilink("[[Bob]] and [[Ann]]"), null);
  assert.equal(parseWikilink("[[]]"), null);
});
