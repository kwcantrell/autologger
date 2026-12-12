# Fixture guide to prompt caching

## Why cache

A cached prefix is reused instead of being processed again, which lowers both cost and latency for repeated requests. Caching pays off only when the same long prefix is sent many times.

## Keeping prefixes stable

Place the instructions and reference material that never change at the start of the prompt. Any edit inside the cached prefix invalidates everything after it, so put per-request data at the end.
