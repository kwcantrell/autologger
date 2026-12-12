# Fixture guide to timeouts

## Budgets

Give every request a total time budget and pass what is left of it to each downstream call. A call that ignores the remaining budget can keep working long after the caller has given up.

## Defaults

A missing timeout is a bug. Set an explicit timeout on every network call, because the library default is often unlimited.
