# Fixture guide to secrets

## Storage

Keep secrets in a managed secret store and load them at start-up. A secret committed to a repository must be treated as leaked, even if the commit is later removed.

## Exposure

Never write a secret to a log line or an error message. Rotate a secret as soon as there is any sign that it was exposed.
