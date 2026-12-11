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
| Show key terms | 3 | Already typed for transcription. Session key terms go per job (below). |
| Per job, as `sessionTerms` (not in the profile): session key terms, show key terms, the episode title's capitalized spans minus the show's own name ("Tom Schaar", "Paris Olympics"), proper nouns this episode's YouTube comments name ≥ 3 times | — | Free and specific to the episode; boosted ×2. |
| Wiki pages of kind `person` (title without "(producer)" notes) and their aliases | 2 | Team and show layers. Aliases that are joke names are harmless. |
| Proper nouns that agents wrote into the team's corrected transcripts | 2 | Sponsors and recurring people (BlueChew, Saatva, LeeAnn). A capitalized, non-sentence-initial run seen ≥ 2 times; checked like every guessed name (below). |
| Sponsors: web addresses said ≥ 2 times in the team's transcripts or corrections, and URLs and names in ad-read events | 2 | Each URL with a spoken `soundsLike` ("hims dot com slash yannis") and its brand ("Hims"). |
| Speaker names from corrected transcripts ("Guest: Sam Tripoli" → "Sam Tripoli") | 2 | Skip role labels (Crew, Clip, Music, Producer, Speaker N). |
| Wiki `bit` / `topic` titles and aliases of ≤ 3 words | 1 | Long descriptive titles are never said verbatim. |
| Proper nouns in the team's chapter (topic) titles | 1 | Title-cased throughout, so the weakest source: a single plain word goes in only when the transcripts write it as a name. |

Keep terms ≤ 50 characters; de-duplicate case-insensitively, keeping the highest weight.

Guessed names (corrections, ad reads, chapter titles, bits/topics) are checked against the team's
own transcripts: a term whose every word the team says in lower case (in ≥ 2 turns), or a single
plain word from chapter titles or bits/topics, goes in only when it is mixed case ("YouTube") or
the transcripts write it capitalized mid-sentence (after a word or comma, not a full stop) at
least as often as in lower case, and in lower case in fewer than 20 turns. "Comedy Store" and
"Zurich" stay; "Holidays", "Padding" and "News" go. One limit: stt's own runs count, so a term
already boosted and snapped to a capital keeps itself in; corrected transcripts undo that.

## Corrections (`corrections[]`)

`{heard, meant}` from the team's repeated transcript edits: the same short fix (≤ 3 words each
side, `meant` a name, number or address) made at least twice; at most 500. Leave out a `heard`
that is an ordinary word or phrase for the team (said in ≥ 30 turns) or another vocabulary term
(it would rewrite correct text: "skull" in "Laughing Skull", "rogan" → "Rogaine"). `~/stt`
applies corrections word by word after decoding.

`soundsLike` is the same mechanism attached to a term; use it for spellings known in advance.

## Speakers (`speakers[]`)

Enrolled voiceprints (named with consent, newest 20 per team speaker), each `{v, model}` with
the model `~/stt` reports in `/healthz` (`speakerModel`); a bare string takes the service's own
model. `id` is the team speaker id, which a run's `match` returns. Match thresholds:
`matchThresholds` in `/healthz`.

## Rules (`rules[]`)

AutoLogger applies show rules itself; `~/stt` only uses the `replace` side of literal rules as
biasing phrases. Sending them is optional.

## Name snapping

Independently of the profile contents, `~/stt` respells words the ASR capitalized that look and
sound like a vocabulary name but are spelled differently ("Leanne" → "LeeAnn", "Burt" →
"Bert", "Lee Ann" → "LeeAnn"); see `snap_names` in `src/stt/text.py`. Multi-word terms also
fix a sound-alike name next to an exact word, in any case ("cloud code" → "Claude Code";
`snap_phrases`). A one-word name the ASR split or hyphenated is joined again when the words
spell it and either are all capitalized or split where the name's own capitals do ("Data Dog",
"open claw", "Claude MD" → "Datadog", "OpenClaw", "CLAUDE.md"; not "a good man" → "Goodman";
`join_compounds`; one-word terms with a capital, 6+ letters, at most one other character and no
hyphen; never across speakers, channels or a pause over 0.5 s, and never where the words
spell a multi-word or hyphenated key term as written).

Snapping never turns a common word or a letter into a name: "meter" (METR), "codecs" (Codex), "threats"
(threads) and "Z editor" (Zed) stay as heard even when the name is a key term, because the same
word is often meant. A name the ASR turns into a common word needs the term in the profile or
the job's `sessionTerms` (boosting fixes some: "dangerously skipped permissions" → "dangerously
skip permissions") or a `soundsLike` the app chooses on purpose. A term that no source of the
team or space writes never reaches `~/stt` at all (#526: METR, Zed and OpenClaw appear in none
of the Study pilot's claims, page titles or document titles).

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
