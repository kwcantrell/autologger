// Importing a module registers its ops. Study configures the documents and knowledge modules
// first (hosts.ts), then its own ops, then the modules' ops; the order is the MCP tool order.
import '../db.ts'; // configures the kernel (op input schemas) before any op registers
import '../hosts.ts';
import './study.ts';
import { documentChangeEntities } from '@autologger/documents';
import '@autologger/documents/ops/documents';
import '@autologger/knowledge/ops/wiki';
import { registerChangeEntity } from '@autologger/kernel';
import { wikiPageChangeEntity } from '@autologger/knowledge';
import {
  wikiApprovalChangeEntity,
  wikiGateResultChangeEntity,
} from '@autologger/knowledge/ops/study';

for (const [name, def] of Object.entries(documentChangeEntities))
  registerChangeEntity(name as 'document' | 'doc_source', def as never);
registerChangeEntity('wiki_page', wikiPageChangeEntity as never);
registerChangeEntity('wiki_gate_result', wikiGateResultChangeEntity as never);
registerChangeEntity('wiki_approval', wikiApprovalChangeEntity as never);
