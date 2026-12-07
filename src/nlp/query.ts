import type { Corpus, Access, Relation } from '../corpus/corpus.js';
import { intersection, type Interval } from './date.js';
import { int, keys, obj, sha, text } from '../corpus/validate.js';
import { events, publicEvent, type Event, type EvidenceStatus } from '../chronicle/events.js';
import { relationships } from '../chronicle/provenance.js';
import { independent } from '../chronicle/independence.js';
import { extract, type Claim, type Stance } from './extract.js';
import { normalize, OffsetText } from './offset.js';
import { ExtractLexicon } from './lexicon.js';
import { rankQuotes, readQuoteRequest, type SearchHit } from './search.js';
import { inspectDecisions, resolveDecision, type Decision, type DecisionEntry } from '../desk/decision.js';
import type { JournalState } from '../desk/journal.js';

/**
 * Unified retrieval. One request returns two independently usable sections:
 *  - `quotes` / `items`: locatable verbatim clauses with UTF-16 spans and the
 *    corpus snapshot they were read from;
 *  - `conclusions`: event conclusions resolved through the entity vocabulary
 *    (including old aliases / renames), each carrying its adjudication state,
 *    the decision and the corpus version that decision was made against, plus
 *    the opposing claims and in-scope association candidates.
 *
 * In the public audience every derived structure is rebuilt from public
 * testimony only: private interviews never enter quote ranking, event
 * projection, witness clustering or report-association links.
 */

export interface UnifiedQueryRequest {
  query: string;
  audience: Access;
  from: number | null;
  to: number | null;
  offset: number;
  limit: number;
  conclusionOffset: number;
  conclusionLimit: number;
  journal?: string;
}

export function readUnifiedRequest(input: unknown): UnifiedQueryRequest {
  const row = obj(input, '统一检索');
  keys(row, ['query', 'audience', 'from', 'to', 'offset', 'limit',
    'conclusionOffset', 'conclusionLimit', 'journal'], '统一检索');
  const quote = readQuoteRequest({
    query: row.query, audience: row.audience, from: row.from, to: row.to,
    offset: row.offset, limit: row.limit,
  });
  const conclusionOffset = int(row.conclusionOffset ?? 0, 0, 100000, '结论偏移量');
  const conclusionLimit = int(row.conclusionLimit ?? 50, 1, 200, '结论条数');
  const journal = row.journal === undefined ? undefined : text(row.journal, 512, '编辑工作区路径');
  return {
    ...quote,
    conclusionOffset,
    conclusionLimit,
    ...(journal === undefined ? {} : { journal }),
  };
}

export type QuoteKind = 'adopted' | 'supporting' | 'opposing' | 'context' | 'text';

export interface QuoteRef extends SearchHit {
  claimIds: string[];
  eventIds: string[];
  kind: QuoteKind;
  access: Access;
  /** SHA-256 of the canonical corpus snapshot this quote was retrieved from. */
  corpusVersion: string;
  contributor?: string;
  recordGroup?: string;
}

export interface ClaimLocator {
  id: string;
  when: Interval;
  stance: Stance;
  interview: string;
  turn: string;
  start: number;
  end: number;
  quote: string;
  access: Access;
}

export type Disposition = 'adopted' | 'reviewed' | 'withdrawn' | 'stale' | 'unreviewed';
export type ConclusionGroup = 'active' | 'withdrawn' | 'stale' | 'disputed' | 'unconfirmed';

export interface TrailEntry {
  number: number;
  generation: string;
  request: string;
  input: string;
  action: 'set' | 'withdraw';
  editor: string;
  decision: Decision | null;
  event: string | null;
}

export interface AdoptedBasis {
  method: 'editor';
  date: Interval;
  editor: string;
  note: string;
  decisionEventVersion: string;
  receiptNumber: number;
  requestId: string;
  evidence: ClaimLocator[];
  /** Selected approval citations that are not visible under this audience. */
  restrictedSelected: number;
}

export interface AssociationView {
  independentWitnesses: number;
  witnessGroups: string[][];
  links: ReturnType<typeof relationships>['items'];
  examined: number;
  truncated: boolean;
}

export interface Conclusion {
  event: string;
  subject: string;
  subjectLabel: string;
  relation: Relation;
  matchedNames: string[];
  matchReasons: string[];
  status: EvidenceStatus;
  date: Interval | null;
  group: ConclusionGroup;
  disposition: Disposition;
  /** False when a public query's approved decision only cites private evidence. */
  publiclyUsable: boolean;
  decisionState: DecisionEntry['state'] | null;
  decision: Decision | null;
  /** Corpus fingerprint of the corpus currently being queried. */
  corpusVersion: string;
  /** Corpus fingerprint recorded on the receipt that set the current decision. */
  decidedCorpusVersion: string | null;
  decidedAt: { number: number; generation: string; request: string; editor: string } | null;
  trail: TrailEntry[];
  adopted: AdoptedBasis | null;
  supporting: ClaimLocator[];
  opposing: ClaimLocator[];
  associations: AssociationView;
  relevance: number;
  rank: number;
}

export interface TextOnlyRef {
  interview: string;
  turn: string;
  start: number;
  end: number;
  quote: string;
}

export interface UnifiedResult {
  schema: 1;
  query: string;
  audience: Access;
  scope: {
    archive: string;
    corpusSha256: string;
    minimumWitnesses: number;
    corpusInterviews: number;
    visibleInterviews: number;
    visibleInterviewIds: string[];
  };
  total: number;
  next: number | null;
  offset: number;
  limit: number;
  items: QuoteRef[];
  quotes: { total: number; next: number | null; items: QuoteRef[] };
  conclusions: Conclusion[];
  conclusionTotal: number;
  conclusionNext: number | null;
  conclusionOffset: number;
  conclusionLimit: number;
  groups: {
    active: string[];
    withdrawn: string[];
    stale: string[];
    disputed: string[];
    unconfirmed: string[];
    textOnly: TextOnlyRef[];
  };
  counts: {
    quotes: number;
    textOnly: number;
    context: number;
    conclusions: number;
    active: number;
    withdrawn: number;
    stale: number;
    adopted: number;
  };
}

function sourceKey(interview: string, turn: string, start: number, end: number): string {
  return `${interview}\u0000${turn}\u0000${start}\u0000${end}`;
}

function locator(claim: Claim): ClaimLocator {
  return {
    id: claim.id, when: claim.when, stance: claim.stance,
    interview: claim.source.interview, turn: claim.source.turn,
    start: claim.source.start, end: claim.source.end,
    quote: claim.source.quote, access: claim.source.access,
  };
}

function byLocator(rows: ClaimLocator[]): ClaimLocator[] {
  return [...rows].sort((a, b) =>
    a.interview.localeCompare(b.interview, 'en')
    || a.turn.localeCompare(b.turn, 'en')
    || a.start - b.start || a.end - b.end);
}

const KIND_PRIORITY: Record<QuoteKind, number> = {
  adopted: 0, supporting: 1, opposing: 2, context: 3, text: 4,
};

function conclusionTier(c: Conclusion): number {
  if (c.disposition === 'adopted' && c.adopted) return 0;
  if (c.disposition === 'reviewed') return 1;
  if (c.group === 'active' && c.status === 'corroborated') return 2;
  if (c.group === 'disputed') return 3;
  if (c.disposition === 'stale') return 4;
  if (c.disposition === 'withdrawn') return 5;
  return 6;
}

export function unifiedSearch(corpus: Corpus, input: unknown, journal?: JournalState): UnifiedResult {
  const request = readUnifiedRequest(input);
  const audience = request.audience;
  const corpusVersion = sha(corpus);
  const extraction = extract(corpus);
  const fullEvents = events(corpus, extraction);

  const interviewsById = new Map(corpus.interviews.map(item => [item.id, item]));
  const visibleInterviews = corpus.interviews.filter(item =>
    audience === 'internal' || item.access === 'public');

  // --- Quote ranking: the shared scoped ranker (private chunks excluded). ---
  const ranked = rankQuotes(corpus, request);

  // Index every extracted claim by the exact clause span its source cites.
  const claimsBySource = new Map<string, Claim[]>();
  for (const claim of extraction.claims) {
    const key = sourceKey(claim.source.interview, claim.source.turn,
      claim.source.start, claim.source.end);
    const rows = claimsBySource.get(key) ?? [];
    rows.push(claim);
    claimsBySource.set(key, rows);
  }

  // --- Audience projection of every event; public rebuilds from public claims. ---
  const views = new Map<string, Event>();
  for (const event of fullEvents) {
    const view = audience === 'public' ? publicEvent(event, corpus.minimumWitnesses) : event;
    if (view) {
      views.set(event.id, view);
    }
  }
  const fullById = new Map(fullEvents.map(event => [event.id, event]));

  // --- Adjudication state from the editorial journal (if supplied). ---
  const decisionEntries = journal ? inspectDecisions(fullEvents, journal.decisions) : [];
  const decisionStateById = new Map(decisionEntries.map(entry => [entry.decision.event, entry]));
  const currentDecisionById = new Map((journal?.decisions ?? []).map(decision => [decision.event, decision]));

  const trails = new Map<string, TrailEntry[]>();
  const recordTrail = (event: string, entry: TrailEntry): void => {
    const rows = trails.get(event) ?? [];
    rows.push(entry);
    trails.set(event, rows);
  };
  if (journal) {
    for (const receipt of journal.receipts) {
      const stamp = { number: receipt.number, generation: receipt.generation,
        request: receipt.request, input: receipt.input };
      if (receipt.operation.action === 'set') {
        const decision = receipt.operation.choice;
        recordTrail(decision.event, { ...stamp, action: 'set', editor: decision.editor,
          decision, event: null });
      } else {
        recordTrail(receipt.operation.event, { ...stamp, action: 'withdraw',
          editor: receipt.operation.editor, decision: null, event: receipt.operation.event });
      }
    }
  }

  // --- Resolve query words through the entity vocabulary (label + aliases). ---
  const lexicon = new ExtractLexicon(corpus.entities);
  const queryOffset = new OffsetText(request.query);
  const resolved = new Map<string, Set<string>>();
  for (const mention of lexicon.mentions(queryOffset)) {
    for (const entity of mention.entities) {
      const names = resolved.get(entity.id) ?? new Set<string>();
      names.add(mention.raw);
      resolved.set(entity.id, names);
    }
  }

  // --- Enrich quote hits with claim/event links and citation scope. ---
  const refs: QuoteRef[] = ranked.map(hit => {
    const linked = claimsBySource.get(sourceKey(hit.interview, hit.turn, hit.start, hit.end)) ?? [];
    const interview = interviewsById.get(hit.interview);
    const ref: QuoteRef = {
      ...hit,
      claimIds: linked.map(claim => claim.id).sort(),
      eventIds: [...new Set(linked.map(claim => claim.subject + ':' + claim.relation))].sort(),
      kind: 'text',
      access: interview?.access ?? 'public',
      corpusVersion,
    };
    if (audience === 'internal' && interview) {
      ref.contributor = interview.contributor;
      ref.recordGroup = interview.recordGroup;
    }
    return ref;
  });

  // --- Candidate conclusions: alias resolution, linked quote text, year window. ---
  const yearWindow = request.from === null && request.to === null
    ? null : { lo: request.from ?? 1900, hi: request.to ?? 2100 };
  const candidateIds = new Set<string>();
  for (const subject of resolved.keys()) {
    for (const event of views.values()) {
      if (event.subject === subject) {
        candidateIds.add(event.id);
      }
    }
  }
  for (const ref of refs) {
    for (const eventId of ref.eventIds) {
      if (views.has(eventId)) {
        candidateIds.add(eventId);
      }
    }
  }

  const claimKind = new Map<string, QuoteKind>();
  const conclusionClaimIds = new Set<string>();
  const markKind = (ids: readonly string[], kind: QuoteKind, override: boolean): void => {
    for (const id of ids) {
      if (override || !claimKind.has(id)) {
        claimKind.set(id, kind);
      }
    }
  };

  const conclusions: Conclusion[] = [];
  for (const eventId of candidateIds) {
    const view = views.get(eventId)!;
    const full = fullById.get(eventId)!;
    if (yearWindow && (!view.date || !intersectsInterval(view.date, yearWindow))) {
      continue;
    }
    const entity = corpus.entities.find(item => item.id === view.subject);
    const matchedNames = [...(resolved.get(view.subject) ?? [])].sort();
    const matchReasons: string[] = [];
    if (resolved.has(view.subject)) {
      matchReasons.push('entity');
    }
    if (refs.some(ref => ref.eventIds.includes(eventId))) {
      matchReasons.push('text');
    }
    if (yearWindow && view.date) {
      matchReasons.push('date');
    }

    const currentDecision = currentDecisionById.get(eventId) ?? null;
    const entry = decisionStateById.get(eventId) ?? null;
    const trail = trails.get(eventId) ?? [];
    let disposition: Disposition;
    if (currentDecision) {
      disposition = entry?.state === 'valid'
        ? (currentDecision.action === 'approve' ? 'adopted' : 'reviewed')
        : 'stale';
    } else if (trail.length > 0 && trail.at(-1)!.action === 'withdraw') {
      disposition = 'withdrawn';
    } else {
      disposition = 'unreviewed';
    }

    const lastSet = [...trail].reverse().find(row => row.action === 'set') ?? null;
    const decidedCorpusVersion = lastSet?.input ?? null;
    const decidedAt = lastSet
      ? { number: lastSet.number, generation: lastSet.generation, request: lastSet.request,
          editor: lastSet.editor }
      : null;

    // The adopted basis is the editor's resolved selection, projected into scope.
    let adopted: AdoptedBasis | null = null;
    let publiclyUsable = true;
    if (disposition === 'adopted' && currentDecision) {
      const resolvedDecision = resolveDecision(full, currentDecision);
      const visibleIds = new Set(view.claims.map(claim => claim.id));
      const visibleEvidence = resolvedDecision.evidence.filter(claim => visibleIds.has(claim.id));
      const restrictedSelected = resolvedDecision.evidence.length - visibleEvidence.length;
      const date = visibleEvidence.reduce<Interval | null>(
        (acc, claim) => (acc ? intersection(acc, claim.when) : claim.when), null);
      if (visibleEvidence.length > 0 && date && visibleEvidence.every(c => c.stance === 'affirmed')) {
        adopted = {
          method: 'editor', date, editor: currentDecision.editor, note: currentDecision.note,
          decisionEventVersion: currentDecision.version, receiptNumber: lastSet!.number,
          requestId: lastSet!.request, evidence: byLocator(visibleEvidence.map(locator)),
          restrictedSelected,
        };
        markKind(adopted.evidence.map(item => item.id), 'adopted', true);
      } else {
        publiclyUsable = false;
      }
    }

    const byId = new Map(view.claims.map(claim => [claim.id, claim]));
    for (const claim of view.claims) {
      conclusionClaimIds.add(claim.id);
    }
    const supporting = byLocator(view.direct.map(id => locator(byId.get(id)!)));
    const opposing = byLocator(view.conflicting.map(id => locator(byId.get(id)!)));
    markKind(view.conflicting, 'opposing', false);
    markKind(view.direct, 'supporting', false);

    const associationLinks = relationships(view);
    const independence = independent(view.claims.filter(claim => claim.stance === 'affirmed'));
    const linkedScores = refs.filter(ref => ref.eventIds.includes(eventId)).map(ref => ref.score);
    const relevance = (linkedScores.length ? Math.max(...linkedScores) : 0)
      + (resolved.has(view.subject) ? 3 : 0)
      + (matchedNames.some(name => normalize(request.query) === normalize(name)) ? 2 : 0);

    let group: ConclusionGroup;
    if (disposition === 'withdrawn') {
      group = 'withdrawn';
    } else if (disposition === 'stale') {
      group = 'stale';
    } else if (disposition === 'adopted' && adopted) {
      group = 'active';
    } else if (disposition === 'reviewed') {
      group = 'active';
    } else if (!publiclyUsable) {
      group = 'unconfirmed';
    } else if (view.status === 'corroborated') {
      group = 'active';
    } else if (view.status === 'contradicted') {
      group = 'disputed';
    } else {
      group = 'unconfirmed';
    }

    conclusions.push({
      event: eventId, subject: view.subject,
      subjectLabel: entity?.label ?? view.subject, relation: view.relation,
      matchedNames, matchReasons, status: view.status, date: view.date,
      group, disposition, publiclyUsable,
      decisionState: entry?.state ?? null, decision: currentDecision,
      corpusVersion, decidedCorpusVersion, decidedAt, trail,
      adopted, supporting, opposing,
      associations: {
        independentWitnesses: independence.size, witnessGroups: independence.groups,
        links: associationLinks.items, examined: associationLinks.examined,
        truncated: associationLinks.truncated,
      },
      relevance: Math.round(relevance * 1000) / 1000, rank: 0,
    });
  }

  // Adjudicative tier dominates text relevance: an finally accepted record for
  // the same entity always precedes low-quality word-only matches.
  conclusions.sort((a, b) => conclusionTier(a) - conclusionTier(b)
    || b.relevance - a.relevance
    || (a.date?.lo ?? Infinity) - (b.date?.lo ?? Infinity)
    || a.event.localeCompare(b.event, 'en'));
  conclusions.forEach((row, index) => { row.rank = index + 1; });

  // Finalize quote kinds against the conclusion membership map.
  for (const ref of refs) {
    let kind: QuoteKind = 'text';
    for (const claimId of ref.claimIds) {
      const mapped = claimKind.get(claimId);
      if (mapped && KIND_PRIORITY[mapped] < KIND_PRIORITY[kind]) {
        kind = mapped;
      }
    }
    // Linked but non-direct testimony (reported/uncertain, or not curated as a
    // conflict) stays attached to its conclusion as context rather than being
    // mistaken for a word-only match.
    if (kind === 'text' && ref.claimIds.some(id => conclusionClaimIds.has(id))) {
      kind = 'context';
    }
    ref.kind = kind;
  }

  const quoteNext = request.offset + request.limit;
  const quotePage = refs.slice(request.offset, quoteNext);
  const conclusionNextOffset = request.conclusionOffset + request.conclusionLimit;
  const conclusionPage = conclusions.slice(request.conclusionOffset, conclusionNextOffset);

  const idsByGroup = (group: ConclusionGroup): string[] =>
    conclusions.filter(row => row.group === group).map(row => row.event);
  const textOnly: TextOnlyRef[] = refs.filter(ref => ref.kind === 'text').map(ref => ({
    interview: ref.interview, turn: ref.turn, start: ref.start, end: ref.end, quote: ref.quote,
  }));
  const activeIds = idsByGroup('active');
  const withdrawnIds = idsByGroup('withdrawn');
  const staleIds = idsByGroup('stale');
  const disputedIds = idsByGroup('disputed');
  const unconfirmedIds = idsByGroup('unconfirmed');

  return {
    schema: 1, query: request.query, audience,
    scope: {
      archive: corpus.archive, corpusSha256: corpusVersion,
      minimumWitnesses: corpus.minimumWitnesses,
      corpusInterviews: corpus.interviews.length,
      visibleInterviews: visibleInterviews.length,
      visibleInterviewIds: visibleInterviews.map(item => item.id).sort(),
    },
    total: refs.length,
    next: quoteNext < refs.length ? quoteNext : null,
    offset: request.offset, limit: request.limit,
    items: quotePage,
    quotes: { total: refs.length, next: quoteNext < refs.length ? quoteNext : null, items: quotePage },
    conclusions: conclusionPage,
    conclusionTotal: conclusions.length,
    conclusionNext: conclusionNextOffset < conclusions.length ? conclusionNextOffset : null,
    conclusionOffset: request.conclusionOffset, conclusionLimit: request.conclusionLimit,
    groups: {
      active: activeIds, withdrawn: withdrawnIds, stale: staleIds,
      disputed: disputedIds, unconfirmed: unconfirmedIds, textOnly,
    },
    counts: {
      quotes: refs.length, textOnly: textOnly.length,
      context: refs.filter(ref => ref.kind === 'context').length,
      conclusions: conclusions.length,
      active: activeIds.length, withdrawn: withdrawnIds.length, stale: staleIds.length,
      adopted: conclusions.filter(row => row.disposition === 'adopted' && row.adopted).length,
    },
  };
}

function intersectsInterval(a: Interval, b: Interval): boolean {
  return a.lo <= b.hi && b.lo <= a.hi;
}

/** Alias for callers that prefer the action-oriented name. */
export const unifiedQuery = unifiedSearch;
