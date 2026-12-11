---
title: Transcripts
section: guide
order: 30
description: Record or import audio, steer transcription with key terms and rules, and fix lines and speakers.
---

# Transcripts

Record in the browser or upload a file, and AutoLogger transcribes it with speaker labels. Each
line is timecoded to the same clock as your log, so selecting a word jumps the player there.

Transcription runs in the background on the server. If your server has no transcription set up,
audio is still stored and playable, and agents can add transcript lines over MCP.

## Add audio to a session

Use the **Audio** menu in the session's tab row:

| Item                 | What it does                                                                 |
| -------------------- | ---------------------------------------------------------------------------- |
| Import audio file…   | Uploads an audio or video file. It is placed after the session's last audio. |
| Import from YouTube… | Downloads the audio of one video in the background.                          |
| Audio segments       | Lists the session's audio with each segment's status.                        |
| Key terms…           | Names the transcriber listens for in this session.                           |
| Import transcript…   | Loads an SRT, WebVTT or JSON transcript; see below.                          |

You can also record: choose **Record audio** while timecode rolls. Recording follows the session
clock and stops when timecode stops. Each recording, file or import is one **audio segment** and
is transcribed on its own.

Audio segment statuses: Uploading, Ready, Transcribing, Transcribed, Failed. In **Audio segments**
you can **Transcribe again** or **Delete** a segment. Deleting removes its audio and the transcript
made from it, and cannot be undone.

## Follow transcription progress

The **Transcript** tab shows a status next to the word count: No transcript, Transcribing…, Partly
transcribed, Transcribed or Transcription failed. Lines appear as they finish.

The **Background jobs** button in the sidebar lists YouTube imports, transcriptions and video
compilations of the show that are queued, running or failed. A failed job offers **Retry** (or
**Transcribe again**) and **Dismiss**.

## Steer spelling with key terms

Key terms are names and jargon the transcriber should listen for, such as a guest's name.

- **Session key terms**: **Audio › Key terms…**, or **Edit key terms…** in Session details. Use
  these for anything said in this session only, such as guests.
- **Show key terms**: **Settings › Show details › Key terms**, one per line. They are sent with
  every session of the show, after the session's own terms.

Keep show key terms to names said in every session, like the hosts and the show's name. The
transcriber can push a key term into audio that doesn't contain it, so a guest's name on the show
can turn up in other episodes.

| Limit               | Value         |
| ------------------- | ------------- |
| Terms per list      | 50            |
| Characters per term | 50            |
| Characters in total | 1000 per list |

Key terms apply to transcriptions that run after you save them. To use them on audio already
transcribed, choose **Save & re-transcribe** in the Key terms dialog. The new transcription replaces
the machine transcript; your corrections are re-applied where their words are found again (see
below).

## Choose the transcriber

When your server runs the self-hosted transcription service, **Settings › Show details** has three
more settings. They apply to new transcriptions; transcribe a session again to update it.

| Setting         | Choices        | What it does                                                                                                                                                                         |
| --------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Transcriber     | Deepgram, stt  | Who transcribes the show. stt runs on your own server and learns your team's names, sponsors and corrections.                                                                        |
| Quality         | Fast, Accurate | stt only. Fast is about 80× real time. Accurate is about 7× real time (a 3-hour episode takes about 35 minutes) and gets numbers and exact wording right more often.                 |
| Nightly upgrade | On, Off        | stt only. Each night the server transcribes recordings that only have a fast transcript again with Accurate. Your corrections carry over. Work you start yourself always goes first. |

To upgrade one recording now, choose **Transcribe again with stt, accurate** next to it in
**Audio › Audio segments**. Agents can do the same with `media_retranscribe`, and can set the
transcriber for one session with `sessions_update`.

With stt, AutoLogger sends your server's transcription service the team's names and terms so it
can spell them: show key terms, wiki titles, speaker names, corrections, chapter titles, names
from YouTube comments and the text of ad-read events. That service runs on your own server;
nothing goes to a third party.

## Turn smart formatting off

**Settings › Show details › Smart formatting** writes numbers, dates and money as digits and
symbols. Turn it off for technical or math talk, where it turns "x squared" into "x2". It applies to
new transcriptions; re-transcribe a session to update it.

## Fix repeated mistakes with replacement rules

**Settings › Show details › Replacement rules** fixes words the transcriber keeps getting wrong,
such as "doctor" for "dr". Each rule has **Find** and **Replace with**, plus options:

| Option | Meaning                                                                          |
| ------ | -------------------------------------------------------------------------------- |
| Aa     | Match case. Off by default: rules ignore case.                                   |
| Ab     | Keep case: "The doctor" becomes "The dr". On by default.                         |
| Word   | Whole words only.                                                                |
| .\*    | Regular expression (PostgreSQL syntax); `\1` in Replace inserts the first group. |

Rules run in order when a session is transcribed, and again whenever it is re-transcribed. A show
can have up to 100 rules. To apply them to a transcript you already corrected by hand, without
re-transcribing, ask an agent: the `transcript_replace` tool applies the show's rules as edits.
An agent can also add a correction it keeps making to the show's rules and key terms
(`transcript_promote`); that change can be undone like any other, as can key terms and rules
saved in Settings or by an agent with `shows_update`.

## Corrections survive re-transcription

Every transcription is kept as it came from the transcriber (a _run_), and every correction —
yours, an agent's, a rule's — is stored on top of it, tied to the time and the words it
changed. When you transcribe again (better key terms, a better model) or import a file, the new
transcription becomes the one you see and each correction is re-applied where its words are
found again, even when the timing moved a little. Corrections the new transcription already gets
right are dropped quietly, and the few whose words changed are listed for review instead of being
applied blindly. Agents see that list with `transcript_review` (`kind: "conflicts"`), which also
lists words the transcriber was unsure of (`"lowConfidence"`) and voices nobody has named yet
(`"unknownSpeakers"`). `transcript_runs` lists a session's transcriptions and
`transcript_setActiveRun` switches back to an earlier one.

## Recognising voices

Your team's transcripts can learn who someone is by their voice. When you rename a speaker the
self-hosted stt transcriber labelled ("Speaker 2"), tick **Remember this voice** in **Rename
speaker**. Only do that when the person agreed (a host may agree for a guest): a voiceprint is
biometric data, and you are recorded as consenting. Later stt transcriptions of the team then
name that person by themselves when the voice matches closely (a score of 0.65 or more).

A weaker match appears above the transcript under **Sounds like**: play where that speaker first
talks, then choose **It's <name>** to confirm, or **Someone else…** to name whoever it really is.

Only people who can edit the session see these suggestions. **Voices…** in the transcript toolbar
shows your team's members the people the team recognises by voice: how many voiceprints each
has, from how many sessions, and who consented and when. With edit access, **Forget voice**
deletes a person's voiceprints and erases their voice from stored transcriptions. Names already
in transcripts stay, and it cannot be undone: the voice is recognised again only after someone
remembers it anew. Only stt transcriptions carry voices; Deepgram and imported transcripts don't.

Agents do the same over MCP: `transcript_edit` with `{ speakerLabel: "Speaker 2", speaker: "Dana
Kim", enrollVoice: true }`, `transcript_review` `"suggestedSpeakers"`, `transcript_voices` and
`transcript_forgetVoice`.

## Edit a line

With write access, hover a line and choose the pencil (**Edit segment**). Press Enter to save,
Shift+Enter for a new line, or Esc to cancel. Words you don't change keep their timings, and the
correction is kept if the session is transcribed again.

## Rename a speaker

Select a speaker's name, such as "Speaker 1", to open **Rename speaker**. The new name replaces it
in every line of the session; a person's name also joins your team's list of speakers. **Remember
this voice** also keeps their voice (see [Recognising voices](#recognising-voices)). An agent
can rename just part of a session, for example only the intro.

## Fix a transcript with an agent

Agents can do what is slow by hand: find every misheard term, correct hundreds of places in one
`transcript_edit` call (addressed by time, as `transcript_text` prints it), and give the second
half of a turn that holds two speakers to the right person. The
[transcript-cleanup skill](/docs/agents/plugins#autologger) does this and reports what it changed.
Every edit shows in the Agents tab and can be undone, a whole call at once.

## Import a transcript file

When you already have a transcript, such as subtitles from an editor, load it instead of
transcribing the audio. Choose **Import transcript…** in the Transcript tab (or in the **Audio**
menu), then:

1. **Choose file**: an SRT or WebVTT subtitle file (`.srt`, `.vtt`), or a `.json` array of lines
   with `startSec`, `endSec`, `speaker` and `text`. The file is read in your browser.
2. **Import into**: the whole session, where file times count from the session start, or one
   recording, where they count from the start of that recording and it is marked transcribed.
3. **Existing transcript**: **Replace** makes the file the transcript (with a recording, only
   that recording's); the transcript it replaces is kept, and your corrections are re-applied
   where the file has the same words. **Append** adds the file's lines and keeps the rest.

The dialog shows how many lines were imported and replaced and which speakers it found. A file it
can't read is refused with the line that failed, and nothing is changed. While a transcription of
the session or that recording is running, wait for it to finish first. The whole import can be
undone in one step from the Agents tab; for a recording, that also puts its status back. Agents can do the same with the `transcript_import` tool.
You need write access to the show.

| Limit         | Value                |
| ------------- | -------------------- |
| File size     | 5,000,000 characters |
| Lines         | 10,000               |
| Text per line | 20,000 characters    |
| Speaker name  | 80 characters        |

Speaker names come from WebVTT voice tags or a label at the start of a cue, such as `Dana:`.

## Export the transcript

The **Export** tab downloads the transcript as speaker-labelled text or as SRT subtitles; see
[Sessions and logging](/docs/guide/sessions-and-logging#export-the-log).

## Related

- [Topics](/docs/guide/topics): chapters from the transcript.
- [Importing from YouTube](/docs/guide/importing-from-youtube): import audio from videos and
  playlists.
- [Self-hosting](/docs/developers/self-hosting): setting up storage and transcription on a server.
