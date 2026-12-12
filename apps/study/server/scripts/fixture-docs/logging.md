# Fixture guide to structured logging

## Fields

Write each log entry as one JSON object with a timestamp, a level, a message and a request identifier. Structured entries can be filtered and counted without parsing free text.

## Correlation

Pass the request identifier to every service a request touches. With one shared identifier an engineer can follow a single request across all of them.
