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

test("matchRank puts exact before prefix before substring", async () => {
  const { matchRank } = await import("./links.ts");
  assert.equal(matchRank("stefan", ["Stefan"]), 0);
  assert.equal(matchRank("ste", ["Stefan"]), 1);
  assert.equal(matchRank("login", ["PR-12", "Fix login"]), 2);
  assert.equal(matchRank("fix", ["PR-12", "Fix login"]), 1);
  assert.equal(matchRank("sfn", ["Stefan", undefined]), 3);
  assert.equal(matchRank("", ["Stefan"]), 3);
});
