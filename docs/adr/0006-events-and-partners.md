# 6. Transactional outbox, idempotent consumers, signed webhooks

Status: accepted

## Context

A completed visit has to create charges, submit a claim and notify people. The pharmacy, the
lab and the clearinghouse answer minutes or days later, sometimes twice and sometimes out of
order. PostgreSQL and Redis cannot commit together.

## Options

1. **Do everything in the request.** The physician waits for the clearinghouse.
2. **Commit, then add a job to Redis.** A crash between the two loses the event for good.
3. **Write the event in the same transaction**, and relay it afterwards.

## Decision

Option 3, with BullMQ behind it.

- A service writes to `outbox_events` in its own transaction. The worker relays unpublished
  rows to one queue per consumer.
- Delivery is at least once. A consumer inserts `(consumer, event_id)` into `processed_events`
  in the transaction that does its work, so a repeat changes nothing.
- Failed jobs retry with growing delays, eight times. After that they wait in a failed list
  that a system admin can see and retry.
- Partners receive an idempotency key with each request, so a retry does not create a second
  order or claim.

Webhooks are signed with HMAC-SHA256 over the timestamp, the partner's name, the delivery ID
and the raw body, and are refused after five minutes. Each partner has its own secret, so one
partner cannot speak for another, and the name inside the signature keeps a captured delivery
from being sent again on another partner's path. The API stores the delivery under its unique ID, answers 202,
and leaves the work to the worker. Status changes follow the state machine, so a late
"accepted" cannot undo "paid".

A stored delivery has no clinic group until its processor has read it, so it cannot travel
through the outbox. The worker reads `webhook_deliveries` directly, with the same promises:
the processor runs in the transaction that marks the delivery as processed, and a failure is
retried with growing delays, eight times.

## Consequences

- Charges appear a moment after the visit closes. Screens have to say "processing".
- Consumers cannot assume any order, not even for one patient.
- The outbox grows until a nightly job removes published rows older than 14 days.
