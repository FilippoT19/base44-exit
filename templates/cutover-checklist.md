# Cutover checklist

Print it, or keep it open where everyone on the call can see it. One person reads each step
aloud, one person does it, and nothing is ticked before its check has passed. The reasons behind
the order are in [the cutover page](../docs/cutover.md).

- **Date:** <date> · **Start:** <time> · **Planned duration:** <from the rehearsal>
- **Decides to go back:** <name>
- **Going back is possible until:** <time>

## Before the day

- [ ] Every area accepted
- [ ] Full rehearsal done; duration: <minutes>
- [ ] DNS time-to-live lowered
- [ ] Sending domain for email verified
- [ ] Own email provider connected to sign-in; twenty codes in a row arrived
- [ ] The way back written down and read by everyone
- [ ] Users told

## The day

- [ ] 1. Last full copy, sign-ups still open: `pull --full`, `files` → `verify --offline` passes
- [ ] 2. Freeze Base44 (read-only, still on) → a test user cannot save; `pull` still answers
- [ ] 3. Copy once more: `pull`, `files` → few or no changes
- [ ] 4. Load: `push --users --files` → `verify` says "verified"
- [ ] 5. Area scripts into the final tables → each area's counts match its sheet
- [ ] 6. Remove test data → zero test accounts and rows
- [ ] 7. Remove sandbox payment ids → none left
- [ ] 8. Payment provider on live keys → a smallest real payment succeeds and is refunded
- [ ] 9. `OUTBOUND_MODE=live` on the host → set
- [ ] 10. `OUTBOUND_MODE=live` on the database platform → one real email arrives outside the allow-list
- [ ] 11. Sign-in site address and redirect addresses → a reset email links to the real domain
- [ ] 12. Domains added to the host → waiting for DNS
- [ ] 13. DNS records changed, nameservers untouched → resolves to the new host from two networks
- [ ] 14. OAuth origins updated → sign-in with Google works on the real domain
- [ ] 15. Production deployed → the rehearsed build
- [ ] 16. Role by role, by a person → each signs in, sees its own data, does its main task
- [ ] 17. Base44 automations that write or send switched off → none active
- [ ] 18. Users written to

Finished at: <time>

## The way back

- [ ] DNS records restored
- [ ] Base44 writable again
- [ ] `OUTBOUND_MODE` off `live` on both platforms
- [ ] List of what was created on the new system in between, given to the owner

## The first week

- [ ] Base44 left on, read-only
- [ ] Error tracker and sign-in emails watched daily
- [ ] Releases go through staging first
- [ ] Door function and its secret removed
- [ ] Export folder stored encrypted, with a date for its deletion
