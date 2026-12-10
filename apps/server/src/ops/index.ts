// Importing a module registers its ops. AutoLogger configures the knowledge and transcripts
// modules first.
import '../knowledge.ts';
import '../transcripts.ts';
import './teams.ts';
import './shows.ts';
import './sessions.ts';
import './events.ts';
import '@autologger/transcripts/ops/transcript';
import './topics.ts';
import './dashboards.ts';
import '@autologger/knowledge/ops/wiki';
import './search.ts';
import './moments.ts';
import '@autologger/knowledge/ops/graph';
import './changes.ts';
import './admin.ts';
import './media.ts';
import './comments.ts';
import './compilations.ts';
import './tokens.ts';
import './companion.ts';
