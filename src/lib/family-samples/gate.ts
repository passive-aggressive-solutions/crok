/**
 * Step-up gate for the Family sample tools. Permission and the YES check run
 * before the grant is spent. The change runs inside commitMajorStep, so a
 * failed load or remove gives the grant back when the caller uses one transaction.
 */
import { commitMajorStep } from "../auth/mfa-methods-core.ts";
import {
  FAMILY_SAMPLES_DENIED,
  confirmRemoveText,
  loadFamilySamples,
  mayManageFamilySamples,
  removeFamilySamples,
  type SampleLoadResult,
  type SampleRemoveResult,
  type Q,
} from "./core.ts";

/** One scope for both actions. The grant is for this tool, not for a shop. */
export const FAMILY_SAMPLES_SCOPE = "family-samples";

type Actor = { userId: string; softwareOwner: boolean };
type Env = Record<string, string | undefined>;

export async function loadFamilySamplesGated(q: Q, actor: Actor, grantId: string, env: Env): Promise<SampleLoadResult> {
  if (!mayManageFamilySamples(actor)) throw new Error(FAMILY_SAMPLES_DENIED);
  const done = await commitMajorStep(q, actor.userId, "company.sample-load", grantId, env, FAMILY_SAMPLES_SCOPE, () =>
    loadFamilySamples(q, actor),
  );
  return done.value;
}

export async function removeFamilySamplesGated(
  q: Q,
  actor: Actor,
  grantId: string,
  env: Env,
  confirm: string,
): Promise<SampleRemoveResult> {
  if (!mayManageFamilySamples(actor)) throw new Error(FAMILY_SAMPLES_DENIED);
  confirmRemoveText(confirm);
  const done = await commitMajorStep(q, actor.userId, "company.sample-remove", grantId, env, FAMILY_SAMPLES_SCOPE, () =>
    removeFamilySamples(q, actor, confirm),
  );
  return done.value;
}
