# V2 evidence deadline admission (partial #147)

`collectEvidenceV2` accepts an optional `resolutionDeadline`: a positive safe
integer of UTC Unix seconds supplied by the caller from the reviewed market policy.
It is not inferred from provider timestamps, local configuration, or a new refund
policy. Omitting it preserves existing collection behavior and encoded bytes.

The proposed boundary is exclusive: collection may finish only while the injected
clock is strictly before the deadline. At or after it the collector throws
`ProviderEvidenceError` with code `DEADLINE_REACHED`, returning no package. Checks
run before network access, after provider reads, after the decision callback, at
packaging and immediately before return. Invalid deadlines and clock values fail
explicitly. A slow provider or decision cannot return a successful late package.
An already-started request is not cancelled; its late result is rejected.

This is an off-chain admission guard, not authoritative settlement enforcement.
The trusted caller must supply the correct deadline and clock; a successful result
can still become late before transaction inclusion. Provider failures remain
failures and are never converted into fabricated evidence or an Invalid outcome.
The legacy runner and deployed contracts are unchanged.

## Integration still needed

- Maintainers must approve the exclusive deadline boundary and supply the v2
  child-market lifecycle and deadline from #161/#171/#195/#199.
- The contract must enforce its ledger-time deadline atomically and reject late
  settlement regardless of resolver availability. Off-chain wall time is not proof.
- The approved Invalid finalization and share-redemption policy must define who
  may finalize, how claims work, and their ABI. No refund amounts are invented here.
- The UI must read the confirmed chain state, explain the resulting redemption
  eligibility, and distinguish missing evidence from a verified outcome. This PR
  does not add a refund button or imply a successful finalization.
- Rationale support in PR #246 also changes `collectEvidenceV2`. When combining
  these changes, keep the decision-time deadline check after the optional async
  explanation callback, then retain packaging and final-return checks.

Tests cover before/at/after boundaries, slow provider and decision callbacks,
packaging-time crossings, invalid inputs and unchanged deadline-omitted bytes.
These are fixture tests, not end-to-end contract deadline or redemption proofs.
