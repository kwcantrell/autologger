// Importing a module registers its ops. AutoLogger configures the knowledge, transcripts and media
// modules first.
import '../knowledge.ts';
import '../transcripts.ts';
import '../media.ts';
import './teams.ts';
import './shows.ts';
import './sessions.ts';
import './events.ts';
import './topics.ts';
import './dashboards.ts';
import '@autologger/knowledge/ops/wiki';
import './search.ts';
import './moments.ts';
import '@autologger/knowledge/ops/graph';
import './changes.ts';
import './admin.ts';
import './comments.ts';
import './compilations.ts';
import './tokens.ts';
import './companion.ts';
// Last, in the order they registered before transcripts became a module (ops/transcript.ts and
// ops/media.ts were evaluated after the rest through their imports): the MCP tool list keeps it.
import '@autologger/transcripts/ops/transcript';
import './media.ts';
