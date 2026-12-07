import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha } from '../dist/corpus/validate.js';
import { revise } from '../dist/corpus/revision.js';
import { unifiedSearch } from '../dist/nlp/query.js';
import { traceBasis } from '../dist/desk/trace.js';
import { Journal, readChange } from '../dist/desk/journal.js';
import { approval, corpus, dataset, file, folder, run } from './support.mjs';

const PUBLIC_QUERY = { query: '机修厂', audience: 'public', limit: 20 };

function journalWith(t, input, commits) {
  const dir = join(folder(t), 'journal');
  mkdirSync(dir);
  const journal = new Journal(dir, input);
  let expected = null;
  for (const spec of commits) {
    const change = readChange(requestFor(spec, expected));
    const result = journal.commit(change);
    expected = result.receipt.generation;
  }
  return { dir, state: new Journal(dir, input).load() };
}

function requestFor(spec, expected) {
  return { request: spec.request, expected, operation: spec.operation };
}

function approveOp(event, selection) {
  const choice = approval(event, selection ?? event.direct);
  return { action: 'set', choice };
}

function findConclusion(result, id) {
  return result.conclusions.find(row => row.event === id);
}

test('unified search returns locatable quotes and event conclusions with opposing claims', () => {
  const { input } = dataset();
  const r = unifiedSearch(input, PUBLIC_QUERY);

  assert.equal(r.schema, 1);
  assert.equal(r.audience, 'public');
  assert.equal(r.scope.corpusSha256, sha(input));
  assert.equal(r.scope.visibleInterviews, 4);
  assert.deepEqual(r.scope.visibleInterviewIds.sort(), ['a-copy', 'w-a', 'w-b', 'w-c']);

  // Six visible clauses mention the old factory name; every quote is locatable.
  assert.equal(r.total, 6);
  assert.equal(r.items.length, 6);
  for (const quote of r.items) {
    const interview = input.interviews.find(i => i.id === quote.interview);
    const turn = interview.turns.find(t => t.id === quote.turn);
    assert.equal(turn.text.slice(quote.start, quote.end), quote.quote);
    assert.equal(quote.corpusVersion, sha(input));
    assert.equal(quote.access, 'public');
    assert.ok(quote.claimIds.length >= 0);
  }

  const move = findConclusion(r, 'works:move');
  assert.ok(move);
  assert.equal(move.group, 'disputed');
  assert.equal(move.status, 'contradicted');
  assert.deepEqual(move.date, { lo: 1988, hi: 1988 });
  assert.deepEqual(move.matchedNames, ['机修厂']);
  assert.ok(move.matchReasons.includes('entity'));
  assert.equal(move.supporting.length, 1);
  assert.equal(move.supporting[0].interview, 'w-a');
  assert.match(move.supporting[0].quote, /1988年搬迁/);
  // The opposite statement about the adopted date travels with the conclusion.
  assert.equal(move.opposing.length, 1);
  assert.equal(move.opposing[0].interview, 'w-b');
  assert.match(move.opposing[0].quote, /并未搬迁/);
  assert.deepEqual(move.opposing[0].when, { lo: 1988, hi: 1988 });
  // Association candidates are claim-id clusters, not private contributor codes.
  assert.equal(move.associations.independentWitnesses, 1);
  assert.ok(move.associations.links.every(link => link.first && link.second));

  const open = findConclusion(r, 'works:open');
  assert.equal(open.group, 'active');
  assert.equal(open.disposition, 'unreviewed');
  assert.equal(open.status, 'corroborated');
  assert.equal(open.associations.independentWitnesses, 2);
  assert.equal(open.supporting.length, 3);

  // The uncertain rename utterance is only a word match, never a conclusion.
  assert.equal(r.groups.textOnly.length, 1);
  assert.equal(r.groups.textOnly[0].interview, 'w-c');
  assert.match(r.groups.textOnly[0].quote, /记不清是哪年改名/);
  const renameQuote = r.items.find(q => q.interview === 'w-c');
  assert.equal(renameQuote.kind, 'text');
  assert.deepEqual(renameQuote.eventIds, []);

  // Reported speech linked to school:close is context, not a bare text match.
  const wangqiao = unifiedSearch(input, { query: '望桥', audience: 'public', limit: 20 });
  const reported = wangqiao.items.find(q => q.quote.includes('听说'));
  assert.equal(reported.kind, 'context');
  assert.ok(reported.eventIds.includes('school:close'));
  assert.deepEqual(wangqiao.groups.textOnly.map(t => t.interview), ['w-c']);
  const school = findConclusion(wangqiao, 'school:close');
  assert.equal(school.group, 'active');
  assert.equal(school.rank, 1);
});

test('public scope excludes internal testimony from ranking, clusters and association candidates', () => {
  const { input } = dataset();
  const hidden = unifiedSearch(input, { query: '北库', audience: 'public' });
  assert.equal(hidden.total, 0);
  assert.equal(hidden.conclusionTotal, 0);
  assert.deepEqual(hidden.groups.textOnly, []);
  assert.equal(JSON.stringify(hidden).includes('w-d'), false);

  const renamedSite = unifiedSearch(input, { query: '望桥货运场', audience: 'public' });
  // Character tokens still surface the public 望桥 homonym clauses, but the
  // private freight-yard event can never become a public conclusion.
  assert.ok(renamedSite.total >= 1);
  assert.ok(renamedSite.items.every(q => q.access === 'public' && q.interview !== 'w-d'));
  assert.equal(findConclusion(renamedSite, 'park:open'), undefined);
  assert.equal(JSON.stringify(renamedSite).includes('worker-d'), false);

  const internal = unifiedSearch(input, { query: '北库', audience: 'internal' });
  assert.equal(internal.total, 1);
  const quote = internal.items[0];
  assert.equal(quote.interview, 'w-d');
  assert.equal(quote.access, 'internal');
  assert.equal(quote.contributor, 'worker-d');
  assert.equal(quote.recordGroup, 'tape-d');
  const move = findConclusion(internal, 'works:move');
  assert.ok(move.supporting.some(q => q.interview === 'w-d' && q.quote.includes('北库')));
  assert.equal(move.associations.independentWitnesses, 2);

  const park = findConclusion(
    unifiedSearch(input, { query: '望桥货运场', audience: 'internal' }), 'park:open');
  assert.ok(park);
  assert.equal(park.status, 'provisional');
  assert.equal(park.supporting[0].interview, 'w-d');
  assert.equal(park.associations.independentWitnesses, 1);
});

test('an approved conclusion carries its decision and corpus version and outranks word-only matches', t => {
  const { input, events } = dataset();
  const move = events.find(e => e.id === 'works:move');
  const wA = move.claims.find(c => c.source.interview === 'w-a' && c.stance === 'affirmed');
  const { state } = journalWith(t, input, [
    { request: 'approve-move', operation: approveOp(move, [wA.id]) },
  ]);

  const r = unifiedSearch(input, PUBLIC_QUERY, state);
  assert.equal(r.conclusions[0].event, 'works:move');
  const conclusion = findConclusion(r, 'works:move');
  assert.equal(conclusion.rank, 1);
  assert.equal(conclusion.group, 'active');
  assert.equal(conclusion.disposition, 'adopted');
  assert.equal(conclusion.decisionState, 'valid');
  assert.equal(conclusion.decision.action, 'approve');
  assert.equal(conclusion.decision.editor, 'mei');
  assert.equal(conclusion.corpusVersion, sha(input));
  assert.equal(conclusion.decidedCorpusVersion, sha(input));
  assert.equal(conclusion.decidedAt.request, 'approve-move');
  assert.equal(conclusion.trail.length, 1);
  assert.equal(conclusion.trail[0].action, 'set');
  assert.ok(conclusion.adopted);
  assert.deepEqual(conclusion.adopted.date, { lo: 1988, hi: 1988 });
  assert.equal(conclusion.adopted.evidence.length, 1);
  assert.equal(conclusion.adopted.evidence[0].interview, 'w-a');
  assert.equal(conclusion.adopted.restrictedSelected, 0);
  // The dispute is still shown beside the adopted reading.
  assert.equal(conclusion.opposing[0].interview, 'w-b');
  assert.equal(r.counts.adopted, 1);
  // Low-quality word-only testimony remains in its own section, never a conclusion.
  assert.ok(r.groups.textOnly.some(t => t.quote.includes('记不清')));
});

test('withdrawn and still-valid conclusions are distinguishable in the same public query', t => {
  const { input, events } = dataset();
  const open = events.find(e => e.id === 'works:open');
  const { state } = journalWith(t, input, [
    { request: 'approve-open', operation: approveOp(open) },
    { request: 'withdraw-open', operation: { action: 'withdraw', event: 'works:open', editor: 'mei' } },
  ]);

  const r = unifiedSearch(input, PUBLIC_QUERY, state);
  const withdrawn = findConclusion(r, 'works:open');
  assert.equal(withdrawn.disposition, 'withdrawn');
  assert.equal(withdrawn.group, 'withdrawn');
  assert.deepEqual(withdrawn.trail.map(row => row.action), ['set', 'withdraw']);
  assert.equal(withdrawn.decision, null);
  assert.equal(withdrawn.adopted, null);
  assert.deepEqual(r.groups.withdrawn, ['works:open']);
  assert.deepEqual(r.groups.active, []);
  const move = findConclusion(r, 'works:move');
  assert.equal(move.group, 'disputed');
  assert.equal(move.disposition, 'unreviewed');
});

test('a corrected date makes the old decision stale while the old basis stays traceable', t => {
  const original = corpus();
  const { events } = dataset();
  const move = events.find(e => e.id === 'works:move');
  const wA = move.claims.find(c => c.source.interview === 'w-a' && c.stance === 'affirmed');
  const journalDir = join(folder(t), 'journal');
  mkdirSync(journalDir);
  const journal = new Journal(journalDir, original);
  const receipt = journal.commit(readChange({
    request: 'approve-move', expected: null,
    operation: approveOp(move, [wA.id]),
  })).receipt;
  assert.equal(receipt.input, sha(original));

  // A new draft corrects the adopted 1988 date in the w-a transcript to 1989.
  const turn = original.interviews[0].turns.find(turn => turn.id === 't1');
  const at = turn.text.indexOf('1988');
  const revised = revise(original, {
    base: sha(original),
    updates: [{ kind: 'replace_text', interview: 'w-a', turn: 't1',
      start: at, end: at + 4, before: '1988', after: '1989' }],
  });
  assert.match(revised.corpus.interviews[0].turns.find(x => x.id === 't1').text, /1989年搬迁/);

  // Current public query against the new draft: the old adoption is stale.
  const afterState = new Journal(journalDir, revised.corpus).load();
  const current = unifiedSearch(revised.corpus, PUBLIC_QUERY, afterState);
  const stale = findConclusion(current, 'works:move');
  assert.equal(stale.disposition, 'stale');
  assert.equal(stale.group, 'stale');
  assert.equal(stale.decisionState, 'stale');
  assert.equal(stale.corpusVersion, sha(revised.corpus));
  assert.equal(stale.decidedCorpusVersion, sha(original));
  assert.equal(stale.trail[0].input, sha(original));
  assert.deepEqual(current.groups.stale, ['works:move']);
  // The new extraction reads the corrected year but no longer matches the decision version.
  assert.deepEqual(stale.date, { lo: 1989, hi: 1989 });

  // The editor reopens the old snapshot and reconstructs the basis used then.
  const originalState = new Journal(journalDir, original).load();
  const trace = traceBasis(original, originalState, 'works:move');
  assert.equal(trace.corpusMatchesDecisionSnapshot, true);
  assert.equal(trace.decisionState, 'valid');
  assert.deepEqual(trace.basis.date, { lo: 1988, hi: 1988 });
  assert.equal(trace.basis.evidence[0].interview, 'w-a');
  assert.match(trace.basis.evidence[0].quote, /1988年搬迁/);
  assert.equal(trace.receipts[0].input, sha(original));

  // Tracing against the corrected snapshot reports the version mismatch instead
  // of silently presenting the old decision as current.
  const traceAfter = traceBasis(revised.corpus, afterState, 'works:move');
  assert.equal(traceAfter.corpusMatchesDecisionSnapshot, false);
  assert.equal(traceAfter.decisionState, 'stale');
  assert.match(traceAfter.reason ?? '', /版本/);

  const all = traceBasis(original, originalState, null);
  assert.ok(Array.isArray(all.events));
  assert.equal(all.events[0].event, 'works:move');
});

test('renaming an old alias leaves word-only matches behind and keeps the adopted record traceable', t => {
  const original = corpus();
  const { events } = dataset();
  const open = events.find(e => e.id === 'works:open');
  const journalDir = join(folder(t), 'journal');
  mkdirSync(journalDir);
  const journal = new Journal(journalDir, original);
  journal.commit(readChange({ request: 'approve-open', expected: null, operation: approveOp(open) }));

  const renamed = revise(original, {
    base: sha(original),
    updates: [{ kind: 'alias', entity: 'works', from: '机修厂', to: '老机修所' }],
  });

  const state = new Journal(journalDir, renamed.corpus).load();
  const r = unifiedSearch(renamed.corpus, PUBLIC_QUERY, state);
  // Token retrieval still finds the old name in the unchanged transcripts.
  assert.equal(r.total, 6);
  // The short-alias clauses no longer extract into the works event: they are
  // word-only matches and must not fabricate a ranked conclusion.
  const textOnlyQuotes = r.groups.textOnly.map(row => row.quote);
  assert.ok(textOnlyQuotes.some(q => q.includes('机修厂1988年搬迁')));
  assert.ok(textOnlyQuotes.some(q => q.includes('一九八二年正式投产')));
  const conclusion = findConclusion(r, 'works:open');
  assert.ok(conclusion);
  assert.equal(conclusion.disposition, 'stale');
  assert.equal(conclusion.decidedCorpusVersion, sha(original));
  // The surviving full-label quote still anchors the event.
  assert.ok(conclusion.supporting.some(q => q.quote.includes('澄湾机修厂')));
});

test('unified quote paging slices one deterministic ranked list', () => {
  const { input } = dataset();
  const page0 = unifiedSearch(input, { ...PUBLIC_QUERY, limit: 3, offset: 0 });
  const page3 = unifiedSearch(input, { ...PUBLIC_QUERY, limit: 3, offset: 3 });
  const all = unifiedSearch(input, { ...PUBLIC_QUERY, limit: 100, offset: 0 });
  assert.equal(page0.next, 3);
  assert.equal(page3.next, null);
  assert.deepEqual(
    [...page0.items, ...page3.items].map(q => q.interview + q.start),
    all.items.map(q => q.interview + q.start),
  );
});

test('unified request validates fields and the CLI exposes query and trace', t => {
  const { input } = dataset();
  assert.throws(() => unifiedSearch(input, { query: '？', audience: 'public' }), { code: 'query' });
  assert.throws(() => unifiedSearch(input, { query: '机修厂', audience: 'readers' }), { code: 'enum' });
  assert.throws(() => unifiedSearch(input, { query: '机修厂', unexpected: 1 }), { code: 'key' });

  const dir = folder(t);
  const corpusPath = file(join(dir, 'harbor.json'), input);
  const journalDir = join(dir, 'journal');
  mkdirSync(journalDir);
  const { events } = dataset();
  const move = events.find(e => e.id === 'works:move');
  const wA = move.claims.find(c => c.source.interview === 'w-a' && c.stance === 'affirmed');
  new Journal(journalDir, input).commit(readChange({
    request: 'approve-move', expected: null, operation: approveOp(move, [wA.id]),
  }));
  const queryPath = file(join(dir, 'q.json'), { query: '机修厂', audience: 'public' });

  const viaQuery = run(['query', corpusPath, queryPath, journalDir]);
  assert.equal(viaQuery.conclusions[0].event, 'works:move');
  assert.equal(viaQuery.conclusions[0].disposition, 'adopted');

  // The upgraded search command accepts the journal inside the query document.
  const withJournal = file(join(dir, 'q-journal.json'),
    { query: '机修厂', audience: 'public', journal: journalDir });
  const viaSearch = run(['search', corpusPath, withJournal]);
  assert.equal(viaSearch.conclusionTotal, 2);
  assert.equal(viaSearch.conclusions[0].event, 'works:move');
  assert.ok(viaSearch.items.length > 0);

  const trace = run(['trace', corpusPath, journalDir, 'works:move']);
  assert.equal(trace.event, 'works:move');
  assert.equal(trace.decisionState, 'valid');
  assert.equal(trace.basis.date.lo, 1988);

  assert.equal(run(['query', corpusPath], 2).code, 'usage');
});
