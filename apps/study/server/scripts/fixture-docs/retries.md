# Fixture guide to retries

## Backoff

Retry a failed call after a delay that grows with each attempt, and add random jitter so many clients do not retry at the same moment. Give up after a fixed number of attempts and report the failure.

## Idempotency

Only retry an operation that is safe to repeat. Attach an idempotency key to every request that changes state, so a retried request cannot be applied twice.
