-- Earlier history attribution assigned every instruction in a keeper transaction to the tracked wallet's market,
-- including other owners' lost-position closes batched into the same transaction. Those are not the wallet's
-- evidence: they return to unattributed. Instructions owned by a tracked Jupiter wallet keep their legacy label
-- until the instruction-level re-verification pass upgrades them.
UPDATE "scevia"."solana_execution_evidence" AS "evidence"
SET "attribution" = 'unattributed', "native_market" = NULL
WHERE "evidence"."attribution" = 'jupiter_history_attributed'
  AND ("evidence"."owner" IS NULL OR NOT EXISTS (
    SELECT 1 FROM "scevia"."provider_accounts" AS "account"
    WHERE "account"."provider_code" = 'jupiter' AND "account"."external_account_id" = "evidence"."owner"));
