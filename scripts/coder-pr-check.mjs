#!/usr/bin/env node
/**
 * CI step: a pull request from a coder/ branch (opened by the local coder runner) must
 * carry a risk level and a rollback plan in its body. Other branches pass untouched.
 *
 *   CROK_PR_HEAD_REF=<head branch> CROK_PR_BODY=<body> node --experimental-strip-types scripts/coder-pr-check.mjs
 *
 * Both values come from the pull request event through env, never through the shell.
 * Exit 0 = pass or not a coder pull request. Exit 1 = missing risk level or rollback plan.
 */
import { checkCoderPrBody, isCoderBranch } from "../src/lib/coder-risk-core.ts";

const ref = String(process.env.CROK_PR_HEAD_REF ?? "").trim();
if (!ref) {
  console.log("coder-pr-check: not a pull request; nothing to check.");
  process.exit(0);
}
if (!isCoderBranch(ref)) {
  console.log(`coder-pr-check: ${ref} is not a coder branch; nothing to check.`);
  process.exit(0);
}
const result = checkCoderPrBody(process.env.CROK_PR_BODY ?? "");
if (result.ok) {
  console.log(`coder-pr-check: risk ${result.level}, rollback plan present.`);
  process.exit(0);
}
for (const part of result.missing) {
  const what = part === "risk" ? 'a "Risk: LOW|MEDIUM|HIGH" line' : 'a "Rollback:" line followed by at least one "- step" line';
  console.log(`::error::Coder pull request body is missing ${what}.`);
}
process.exit(1);
