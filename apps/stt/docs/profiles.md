# What an app should put in a profile

`PUT /v1/profiles/{teamId}` is the only way team knowledge reaches the model. This is AutoLogger's
recipe, the one that measured best on the YMH import base (18 episodes, 6 shows);
`scripts/build_profile.py` implements it against AutoLogger's dev database and is the reference for
AutoLogger's profile builder. Results: "Measurements" below and in `apps/stt/docs/models.md`.

## Vocabulary (`vocabulary[]`)

Ordered by `weight` (higher first); the fast model boosts the first 500 phrases (and their
plurals), the accurate model reads the first 150 as context terms. The job's `sessionTerms` come
first and the fast model boosts them twice as hard as profile vocabulary (`STT_SESSION_BOOST`), so
a few terms named for one recording can win where a long profile list must stay gentle. Per
source:

| Source (AutoLogger data) | Weight | Notes |
| --- | --- | --- |
| Session key terms, then show key terms | 3 | Already typed for transcription. Also sent per job as `sessionTerms`. |
| Episode title: capitalized spans, minus the show's own name ("Tom Schaar", "Paris Olympics") | 3 | Free and specific to the episode. |
| Wiki pages of kind `person` (title without "(producer)" notes) and their aliases | 2 | Team and show layers. Aliases that are joke names are harmless. |
| Proper nouns that agents wrote into corrected transcripts of the show's other episodes | 2 | Sponsors and recurring people (BlueChew, Saatva, LeeAnn). A capitalized, non-sentence-initial word seen ≥ 2 times whose lower-case form is rare in the show's transcripts. |
| Speaker names from corrected transcripts ("Guest: Sam Tripoli" → "Sam Tripoli") | 2 | Skip role labels (Crew, Clip, Music, Producer, Speaker N). |
| Wiki `bit` / `topic` titles and aliases of ≤ 3 words | 1 | Long descriptive titles are never said verbatim. |
| Proper nouns in chapter (topic) titles of the show's other episodes | 1 | |
| Proper nouns in this episode's YouTube comments, ≥ 3 times | 1 | Available at import time when comments are fetched. |

Keep terms ≤ 50 characters; de-duplicate case-insensitively, keeping the highest weight.

## Corrections (`corrections[]`)

`{heard, meant}` from promoted edits (`transcript.promote`): when an agent fixes the same
misrecognition of a vocabulary term twice, promote it. Do not promote a `heard` that is an
ordinary word or another vocabulary term (it would rewrite correct text: "skull" in "Laughing
Skull", "rogan" → "Rogaine"). `~/stt` applies corrections word by word after decoding.

`soundsLike` is the same mechanism attached to a term; use it for spellings known in advance.

## Speakers (`speakers[]`)

Confirmed voiceprints, each `{v, model}` with the model `~/stt` reports in `/healthz`
(`speakerModel`). Match thresholds: `matchThresholds` in `/healthz`.

## Rules (`rules[]`)

AutoLogger applies show rules itself; `~/stt` only uses the `replace` side of literal rules as
biasing phrases. Sending them is optional.

## Name snapping

Independently of the profile contents, `~/stt` respells words the ASR capitalized that look and
sound like a vocabulary name but are spelled differently ("Leanne" → "LeeAnn", "Burt" →
"Bert", "Lee Ann" → "LeeAnn"); see `snap_names` in `src/stt/text.py`. Multi-word terms also
fix a sound-alike name next to an exact word, in any case ("cloud code" → "Claude Code";
`snap_phrases`).

## Names, not sentence starts

Take capitalized words that are not at a sentence start and that the source text does not
write in lower case at least as often. A profile that lists "Because", "Build" or "Data" (sentence starts of
claims or chapter titles) used to title-case those words everywhere; `~/stt` now leaves a
one-word plain-capitalized term alone where the transcript treats the word as ordinary, but the
term still takes a boosting slot. Study's builder (`apps/study/server/src/sttProfile.ts`) follows
this: names from claims, page titles and document titles, weighted by how often the space
mentions them.

## Measurements

18 episodes of the YMH import base (6 shows × 3), fast mode (Parakeet), WER and name recall on
the segments agents corrected, word-weighted / pooled over all episodes. Name recall counts
vocabulary terms (the all-sources list) that the corrected text contains and stt also wrote within
±1 s. "Corrections" are learned leave-one-out from stt runs of the show's other two episodes.

| Profile | WER corrected | Clean WER corrected | Name recall corrected | Name precision (whole episode) |
| --- | --- | --- | --- | --- |
| Session + show key terms only (what Deepgram got) | 10.7% | 9.6% | 66.9% | 0.89 |
| + wiki people, bits, topics, speaker names | 10.8% | 9.7% | 68.5% | 0.88 |
| + title, corrected-transcript proper nouns, chapter titles, comments | 10.6% | 9.6% | 74.3% | 0.86 |
| + name snapping | 10.5% | 9.5% | 78.8% | 0.83 |
| + learned corrections | **10.3%** | **9.3%** | **83.1%** | 0.83 |
| Deepgram nova-3 (stored transcripts) | 5.3% | 5.3% | 62.2% | – |

Deepgram's corrected-segment numbers are flattering by construction (the corrections were made on
its output, so its unchanged words count as right), and its low name recall is why agents
edited those segments. Wiki pages alone add little: most names that get misheard are sponsors,
places and one-off guests that only the title, comments and other episodes' corrections carry.
Precision drops a little because the reference itself spells some names inconsistently
("Leanne"/"LeeAnn") and boosted names occasionally land on similar-sounding words.
