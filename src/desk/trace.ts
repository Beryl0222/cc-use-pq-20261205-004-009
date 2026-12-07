import type { Corpus } from '../corpus/corpus.js';
import { InputError, sha } from '../corpus/validate.js';
import type { Interval } from '../nlp/date.js';
import { extract } from '../nlp/extract.js';
import { events } from '../chronicle/events.js';
import { inspectDecisions, resolveDecision, type DecisionEntry } from './decision.js';
import type { JournalState, Receipt } from './journal.js';

/**
 * Reconstructs what an editor's decision was based on at the time it was made.
 * The caller supplies a corpus snapshot (normally the saved new/old corpus file)
 * and the journal; each set receipt records the corpus fingerprint in
 * `input`, while the decision itself records the extracted event version.
 */

export interface TraceEvidence {
  id: string;
  when: Interval;
  stance: string;
  quote: string;
  interview: string;
  turn: string;
  start: number;
  end: number;
  access: string;
  contributor: string;
  recordGroup: string;
}

export interface ReceiptSummary {
  number: number;
  generation: string;
  parent: string | null;
  request: string;
  input: string;
  action: 'set' | 'withdraw';
  editor: string;
}

export interface EventTrace {
  event: string;
  corpusVersion: string;
  corpusMatchesDecisionSnapshot: boolean;
  receipts: ReceiptSummary[];
  latestDecision: DecisionEntry['decision'] | null;
  decisionSnapshotVersion: string | null;
  eventVersionInCorpus: string | null;
  decisionState: DecisionEntry['state'] | null;
  basis: { date: Interval | null; evidence: TraceEvidence[] } | null;
  reason: string | null;
}

export interface TraceReport {
  archive: string;
  corpusVersion: string;
  events: EventTrace[];
}

function touches(receipt: Receipt, event: string): boolean {
  return receipt.operation.action === 'set'
    ? receipt.operation.choice.event === event
    : receipt.operation.event === event;
}

function toEvidence(claim: ReturnType<typeof extract>['claims'][number]): TraceEvidence {
  return {
    id: claim.id, when: claim.when, stance: claim.stance, quote: claim.source.quote,
    interview: claim.source.interview, turn: claim.source.turn,
    start: claim.source.start, end: claim.source.end, access: claim.source.access,
    contributor: claim.source.contributor, recordGroup: claim.source.recordGroup,
  };
}

function traceEvent(corpus: Corpus, state: JournalState, eventId: string): EventTrace {
  const corpusVersion = sha(corpus);
  const receipts = state.receipts.filter(row => touches(row, eventId))
    .sort((a, b) => a.number - b.number);
  if (receipts.length === 0) {
    throw new InputError('event', '编辑历史中没有该事件的决定或撤回记录');
  }
  const latestSet = [...receipts].reverse().find(row => row.operation.action === 'set') ?? null;
  const decision = latestSet?.operation.action === 'set' ? latestSet.operation.choice : null;
  const current = events(corpus, extract(corpus));
  const event = current.find(row => row.id === eventId) ?? null;

  const summary: ReceiptSummary[] = receipts.map(row => ({
    number: row.number, generation: row.generation, parent: row.parent, request: row.request,
    input: row.input, action: row.operation.action,
    editor: row.operation.action === 'set' ? row.operation.choice.editor : row.operation.editor,
  }));

  let decisionState: DecisionEntry['state'] | null = null;
  let basis: EventTrace['basis'] = null;
  let reason: string | null = null;
  if (decision) {
    decisionState = inspectDecisions(current, [decision])[0]?.state ?? null;
    if (!event) {
      reason = '所提供语料中已不存在该事件';
    } else if (decision.version !== event.version) {
      reason = '决定对应的事件版本与所提供语料不一致；请改用决定留存时的语料快照';
    } else {
      try {
        const resolved = resolveDecision(event, decision);
        basis = { date: resolved.date, evidence: resolved.evidence.map(toEvidence) };
      } catch (error) {
        reason = error instanceof Error ? error.message : '决定无法在该语料上复核';
      }
    }
  } else {
    reason = '该事件最后一次相关操作是撤回，旧采信依据仍保存在历史代次中';
  }

  return {
    event: eventId,
    corpusVersion,
    corpusMatchesDecisionSnapshot: latestSet ? latestSet.input === corpusVersion : false,
    receipts: summary,
    latestDecision: decision,
    decisionSnapshotVersion: decision?.version ?? null,
    eventVersionInCorpus: event?.version ?? null,
    decisionState,
    basis,
    reason,
  };
}

export function traceBasis(corpus: Corpus, state: JournalState, eventId: string | null): TraceReport | EventTrace {
  if (eventId !== null) {
    return traceEvent(corpus, state, eventId);
  }
  const ids = [...new Set(state.receipts.flatMap(receipt =>
    receipt.operation.action === 'set'
      ? [receipt.operation.choice.event]
      : [receipt.operation.event]))].sort();
  return {
    archive: corpus.archive,
    corpusVersion: sha(corpus),
    events: ids.map(id => traceEvent(corpus, state, id)),
  };
}
