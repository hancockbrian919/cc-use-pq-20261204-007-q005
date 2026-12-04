import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  at, keyPair, roster, linkRule, ruleMaterial, grantMaterial,
  manifestRegistration, itemReportBody, itemResult, reportSubmission, certifyMaterial,
} from '../examples/fixture.mjs';
import { inspectState } from '../inspection/invariants.mjs';
import { query } from '../inspection/views.mjs';
import { Ledger } from '../storage/ledger.mjs';

function twoFamilyRoster() {
  const site = roster();
  site.families.push({ id: 'radio-bench', title: '合成无线族', latency: 40, loss: 20, sampleTimeout: 120, stationLimit: 14 });
  site.pools.push({ id: 'north', title: '北台区', family: 'radio-bench', trialLimit: 2 });
  site.people.push({ id: 'north-op', roles: ['operator'], pools: ['north'] });
  site.people.push({ id: 'north-plan', roles: ['maintainer'], pools: ['north'] });
  site.people.find((row) => row.id === 'controller').pools.push('north');
  return site;
}

function harness(t, site = roster()) {
  const db = new Ledger(':memory:');
  t.after(() => db.close());
  db.submit('admin', at(0), 'init', { kind: 'initialize', roster: site });
  const put = (id, who, seconds, data) => db.submit(who, at(seconds), id, data).answer;
  const submit = (id, who, seconds, data) => db.submit(who, at(seconds), id, data);
  const view = (name, args, seconds = 20, by = 'audit') =>
    db.transaction(() => query(db.state(), by, { view: name, args }, at(seconds)));
  const key = (id, purpose = 'inspector', family = 'link-bench', seconds = 1) => {
    const pair = keyPair(id);
    put(id, 'admin', seconds, { kind: 'register-key', purpose, family, publicKey: pair.publicKey,
      starts: at(seconds), ends: at(7200), note: id });
    return pair;
  };
  const rule = (id, material, seconds = 6) => put(id, 'admin', seconds, material);
  const grant = (id, keyPairValue, options = {}, seconds = 7) =>
    put(id, 'admin', seconds, grantMaterial(keyPairValue, options));
  const inspect = () => inspectState(db.state(), 'audit');
  return { db, put, submit, view, key, rule, grant, inspect, site };
}

function threeReports(h, link, keys, seconds = 10) {
  const [iso, fmt, start] = keys;
  h.put('rep-iso', 'admin', seconds, reportSubmission(iso, itemReportBody({
    id: 'rep-iso', manifest: 'rel-multi', digest: link.digest, inspector: 'detective-yi', signedAt: at(9), items: [itemResult('isolation')] })));
  h.put('rep-fmt', 'admin', seconds, reportSubmission(fmt, itemReportBody({
    id: 'rep-fmt', manifest: 'rel-multi', digest: link.digest, inspector: 'detective-bing', signedAt: at(9), items: [itemResult('format')] })));
  h.put('rep-start', 'admin', seconds, reportSubmission(start, itemReportBody({
    id: 'rep-start', manifest: 'rel-multi', digest: link.digest, inspector: 'detective-ding', signedAt: at(9), items: [itemResult('startup')] })));
}

function certifiedLink(h, { conflicts, ruleId = 'rule-link', certId = 'cert-link', seconds = 12, certify = true } = {}) {
  const sup = h.key('sup-link', 'supplier');
  const iso = h.key('iso-unit');
  const fmt = h.key('fmt-unit');
  const start = h.key('start-unit');
  h.rule(ruleId, conflicts
    ? ruleMaterial([{ family: 'link-bench', items: ['isolation', 'format', 'startup'], conflicts }])
    : linkRule());
  h.grant('grant-iso', iso, { person: 'detective-yi', items: ['isolation'] });
  h.grant('grant-fmt', fmt, { person: 'detective-bing', items: ['format'] });
  h.grant('grant-start', start, { person: 'detective-ding', items: ['startup'] });
  const link = manifestRegistration('rel-multi', 4, sup);
  h.put('rel-multi', 'admin', 8, link.action);
  threeReports(h, link, [iso, fmt, start]);
  const eval_ = h.view('evaluate-inspection', { release: 'rel-multi' }, 11, 'controller');
  const cert = certify ? h.put(certId, 'controller', seconds, certifyMaterial('rel-multi', eval_.fingerprint)) : null;
  return { sup, iso, fmt, start, link, eval: eval_, cert };
}

test('rulebooks and inspection grants enforce catalog, families and windows', (t) => {
  const h = harness(t);
  h.key('sup', 'supplier');
  const inspector = h.key('iso');

  assert.throws(() => h.rule('bad-rule', ruleMaterial([
    { family: 'link-bench', items: ['isolation', 'format', 'startup'], conflicts: [['isolation', 'bogus']] },
  ])), { code: 'choice' });
  assert.throws(() => h.rule('unknown-family', ruleMaterial([
    { family: 'ghost-family', items: ['isolation'], conflicts: [] },
  ])), { code: 'family_unknown' });
  assert.throws(() => h.rule('pair-outside', ruleMaterial([
    { family: 'link-bench', items: ['isolation'], conflicts: [['isolation', 'format']] },
  ])), { code: 'rule_conflict' });
  const savedRule = h.rule('rule-link', linkRule());
  assert.deepEqual(savedRule.families, ['link-bench']);

  assert.throws(() => h.grant('grant-bad', { id: 'sup' }, { items: ['isolation'] }),
    { code: 'key_scope' });
  assert.throws(() => h.grant('grant-family', inspector, { families: ['no-family'] }), { code: 'family_unknown' });
  assert.throws(() => h.grant('grant-window', inspector, { starts: at(8), ends: at(7), items: ['isolation'] }),
    { code: 'grant_window' });
  assert.throws(() => h.grant('grant-items', inspector, { items: ['telepathy'] }), { code: 'grant_items' });
  const grant = h.grant('grant-iso', inspector, { person: 'yi', items: ['isolation'], families: ['link-bench'] });
  assert.equal(grant.id, 'grant-iso');
  assert.deepEqual(grant.items, ['isolation']);
  const listed = h.view('inspection-grants', { key: 'iso' }, 20);
  assert.equal(listed.total, 1);
  assert.equal(listed.items[0].windowActive, true);
  assert.equal(h.inspect().status, 'consistent');
});

test('manifest registration binds the supplier signature and version uniqueness', (t) => {
  const h = harness(t);
  const sup = h.key('sup', 'supplier');
  const link = manifestRegistration('rel-man', 2, sup);
  assert.throws(() => h.put('other-request', 'admin', 8, link.action), { code: 'release_identity' });
  const accepted = h.put('rel-man', 'admin', 8, link.action);
  assert.equal(accepted.mode, 'itemized');
  assert.throws(() => h.put('rel-man-2', 'admin', 9, manifestRegistration('rel-man-2', 2, sup).action),
    { code: 'version_reused' });
  const tamperPkg = manifestRegistration('rel-tamper', 3, sup);
  const tampered = structuredClone(tamperPkg.action);
  tampered.artifact.body.version = 9;
  assert.throws(() => h.put('rel-tamper', 'admin', 9, tampered), { code: 'signature' });
  assert.equal(h.inspect().status, 'consistent');
});

test('itemized reports must point at the exact manifest and cannot duplicate or use supplier source', (t) => {
  const h = harness(t, twoFamilyRoster());
  const sup = h.key('sup-link', 'supplier');
  const iso = h.key('iso-unit');
  h.rule('rule-link', linkRule());
  h.grant('grant-iso', iso, { person: 'yi', items: ['isolation'] });
  const link = manifestRegistration('rel-multi', 4, sup);
  h.put('rel-multi', 'admin', 8, link.action);

  const good = itemReportBody({ id: 'rep-iso', manifest: 'rel-multi', digest: link.digest,
    inspector: 'yi', items: [itemResult('isolation')] });
  assert.equal(h.put('rep-iso', 'admin', 10, reportSubmission(iso, good)).id, 'rep-iso');

  const wrongDigest = itemReportBody({ id: 'rep-bad-digest', manifest: 'rel-multi', digest: 'a'.repeat(64),
    inspector: 'yi', items: [itemResult('isolation')] });
  assert.throws(() => h.put('rep-bad-digest', 'admin', 10, reportSubmission(iso, wrongDigest)),
    { code: 'report_binding' });
  const wrongManifest = itemReportBody({ id: 'rep-bad-man', manifest: 'rel-other', digest: link.digest,
    inspector: 'yi', items: [itemResult('isolation')] });
  assert.throws(() => h.put('rep-bad-man', 'admin', 10, reportSubmission(iso, wrongManifest)),
    { code: 'report_binding' });
  assert.throws(() => h.put('rep-iso-dup', 'admin', 11, reportSubmission(iso, good)), { code: 'report_duplicate' });

  const supplierBody = itemReportBody({ id: 'rep-sup', manifest: 'rel-multi', digest: link.digest,
    inspector: 'sup-person', items: [itemResult('isolation')] });
  assert.throws(() => h.put('rep-sup', 'admin', 11, reportSubmission(sup, supplierBody)), { code: 'key_scope' });

  const fmt = h.key('fmt-unit', 'inspector', 'link-bench', 11);
  h.grant('grant-fmt-narrow', fmt, { person: 'bing', items: ['format'], starts: at(11), ends: at(7200) }, 11);
  const startupByFmt = itemReportBody({ id: 'rep-start-by-fmt', manifest: 'rel-multi', digest: link.digest,
    inspector: 'bing', signedAt: at(11), items: [itemResult('startup')] });
  assert.throws(() => h.put('rep-start-by-fmt', 'admin', 11, reportSubmission(fmt, startupByFmt)),
    { code: 'grant_scope' });

  const radioIso = h.key('radio-iso', 'inspector', 'link-bench', 11);
  h.grant('grant-radio-narrow', radioIso, { person: 'radio-yi', items: ['isolation'], families: ['radio-bench'], starts: at(11), ends: at(7200) }, 11);
  const radioOut = itemReportBody({ id: 'rep-radio-out', manifest: 'rel-multi', digest: link.digest,
    inspector: 'radio-yi', signedAt: at(11), items: [itemResult('isolation')] });
  assert.throws(() => h.put('rep-radio-out', 'admin', 11, reportSubmission(radioIso, radioOut)),
    { code: 'grant_scope' });

  const expired = h.key('exp-iso', 'inspector', 'link-bench', 12);
  h.grant('grant-expired', expired, { person: 'old-yi', items: ['isolation'], starts: at(12), ends: at(13) }, 12);
  const expiredBody = itemReportBody({ id: 'rep-expired', manifest: 'rel-multi', digest: link.digest,
    inspector: 'old-yi', signedAt: at(12), items: [itemResult('isolation')] });
  assert.throws(() => h.put('rep-expired', 'admin', 13, reportSubmission(expired, expiredBody)),
    { code: 'grant_scope' });

  const forgedBody = itemReportBody({ id: 'rep-forged', manifest: 'rel-multi', digest: link.digest,
    inspector: 'yi', items: [itemResult('isolation')] });
  const forged = reportSubmission(iso, forgedBody);
  const sig = forged.report.signature;
  forged.report.signature = (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1);
  assert.throws(() => h.put('rep-forged', 'admin', 14, forged), { code: 'signature' });

  const dossier = h.view('inspection-dossier', { release: 'rel-multi' }, 15);
  assert.equal(dossier.reports.length, 1);
  assert.equal(dossier.reports[0].signatureVerified, true);
  assert.equal(dossier.evaluation.compliant, false);
  assert.deepEqual(dossier.evaluation.missing, ['format', 'startup']);
  assert.equal(h.inspect().status, 'consistent');
});

test('coverage and recusal engine rejects missing judgments and same-source conflicts', (t) => {
  const h = harness(t);
  const sup = h.key('sup-link', 'supplier');
  const dual = h.key('dual-unit');
  const sameSource = h.key('same-source-key');
  h.rule('rule-triangle', ruleMaterial([
    { family: 'link-bench', items: ['isolation', 'format', 'startup'],
      conflicts: [['isolation', 'format'], ['format', 'startup'], ['isolation', 'startup']] },
  ]));
  h.grant('grant-dual-all', dual, { person: 'detective-shuang', items: ['isolation', 'format', 'startup'] });
  h.grant('grant-same-source', sameSource, { person: null, items: ['isolation', 'startup'] });
  const link = manifestRegistration('rel-multi', 4, sup);
  h.put('rel-multi', 'admin', 8, link.action);

  const allBody = itemReportBody({ id: 'rep-all', manifest: 'rel-multi', digest: link.digest,
    inspector: 'detective-shuang', items: [itemResult('isolation'), itemResult('format'), itemResult('startup')] });
  h.put('rep-all', 'admin', 10, reportSubmission(dual, allBody));
  const evalAll = h.view('evaluate-inspection', { release: 'rel-multi' }, 11, 'controller');
  assert.equal(evalAll.compliant, false);
  assert.equal(evalAll.code, 'recusal_conflict');
  assert.ok(evalAll.conflictChecks.every((row) => !row.satisfied));
  assert.throws(() => h.put('cert-all', 'controller', 12, certifyMaterial('rel-multi', 'f'.repeat(64))),
    { code: 'recusal_conflict' });

  h.put('rep-ss-iso', 'admin', 11, reportSubmission(sameSource, itemReportBody({
    id: 'rep-ss-iso', manifest: 'rel-multi', digest: link.digest, inspector: 'person-a', items: [itemResult('isolation')] })));
  h.put('rep-ss-start', 'admin', 11, reportSubmission(sameSource, itemReportBody({
    id: 'rep-ss-start', manifest: 'rel-multi', digest: link.digest, inspector: 'person-b', items: [itemResult('startup')] })));
  const evalSame = h.view('evaluate-inspection', { release: 'rel-multi' }, 12, 'controller');
  assert.equal(evalSame.compliant, false);
  assert.equal(evalSame.code, 'recusal_conflict');
  assert.equal(h.inspect().status, 'consistent');

  const h2 = harness(t);
  const good = certifiedLink(h2, { conflicts: [['isolation', 'startup'], ['format', 'startup']] });
  assert.equal(good.eval.compliant, true);
  assert.deepEqual(good.eval.chosen, ['rep-fmt', 'rep-iso', 'rep-start']);
  assert.deepEqual(good.eval.persons.sort(), ['detective-bing', 'detective-ding', 'detective-yi']);
  assert.equal(h2.inspect().status, 'consistent');
});

test('certification needs the exact fingerprint, an independent controller and no duplicate issue', (t) => {
  const h = harness(t);
  const ready = certifiedLink(h);
  assert.equal(ready.cert.state, 'certified');
  assert.equal(ready.cert.reissued, false);
  assert.throws(() => h.put('cert-again', 'controller', 13,
    certifyMaterial('rel-multi', ready.eval.fingerprint)), { code: 'certification_active' });

  const h2 = harness(t);
  const ready2 = certifiedLink(h2, { certId: 'cert-ok', certify: false });
  assert.throws(() => h2.put('plan-before-cert', 'planner', 12, { kind: 'submit-plan', pool: 'east',
    release: 'rel-multi', stations: ['bench-a', 'bench-b'], pilots: ['bench-a'], minimum: 1, concurrent: 1,
    starts: at(20), ends: at(300), note: 'x' }), { code: 'plan_release' });
  assert.throws(() => h2.put('cert-bad-fp', 'controller', 13,
    certifyMaterial('rel-multi', 'f'.repeat(64))), { code: 'certification_fingerprint' });
  assert.throws(() => h2.put('cert-admin', 'admin', 13,
    certifyMaterial('rel-multi', ready2.eval.fingerprint)), { code: 'scope' });
  assert.equal(h2.view('evaluate-inspection', { release: 'rel-multi' }, 13, 'operator').compliant, true);
  assert.throws(() => h2.put('cert-op', 'operator', 13,
    certifyMaterial('rel-multi', ready2.eval.fingerprint)), { code: 'scope' });
  const ok = h2.put('cert-ok', 'controller', 13, certifyMaterial('rel-multi', ready2.eval.fingerprint));
  assert.equal(ok.state, 'certified');
  assert.equal(h2.db.audit('audit', false).status, 'verified');
  assert.equal(h2.inspect().status, 'consistent');
});

test('withdrawing a report breaks the certification, previews impact and allows independent re-issue', (t) => {
  const h = harness(t);
  const ready = certifiedLink(h);
  h.key('bench-a-key', 'station', 'link-bench', 18);
  h.key('bench-b-key', 'station', 'link-bench', 18);
  h.put('bench-a', 'planner', 19, { kind: 'enroll-station', pool: 'east', label: 'A', key: 'bench-a-key' });
  h.put('bench-b', 'planner', 19, { kind: 'enroll-station', pool: 'east', label: 'B', key: 'bench-b-key' });
  const work = h.put('work', 'planner', 20, { kind: 'submit-plan', pool: 'east', release: 'rel-multi',
    stations: ['bench-a', 'bench-b'], pilots: ['bench-a'], minimum: 1, concurrent: 1,
    starts: at(20), ends: at(300), note: 'w' });
  h.put('approve', 'controller', 21, { kind: 'approve-plan', plan: 'work', fingerprint: work.fingerprint, note: 'ok' });
  h.put('stage-a', 'operator', 22, { kind: 'stage', plan: 'work', station: 'bench-a', files: ready.link.files });

  const snapshot = h.db.audit('audit', false);
  const preview = h.view('preview-impact', { target: 'report', id: 'rep-start' }, 29, 'admin');
  assert.equal(preview.kind, 'report');
  assert.equal(preview.totals.staged, 1);
  assert.deepEqual(h.db.audit('audit', false), snapshot);

  const withdrawn = h.put('withdraw-start', 'admin', 29,
    { kind: 'withdraw-report', report: 'rep-start', reason: '报告撤回' });
  assert.equal(withdrawn.invalidated, 'cert-link');
  assert.equal(withdrawn.alternative, false);
  assert.deepEqual(withdrawn.work, ['work']);
  assert.equal(withdrawn.stations[0].id, 'bench-a');
  assert.equal(withdrawn.stations[0].changes[0].status, 'cancelled');
  assert.equal(h.view('plan', { plan: 'work' }, 29).status, 'frozen');
  assert.equal(h.view('inspection-dossier', { release: 'rel-multi' }, 30).eligible, false);

  const start2 = h.key('start2-unit', 'inspector', 'link-bench', 31);
  h.grant('grant-start2', start2, { person: 'detective-ding-two', items: ['startup'], starts: at(31), ends: at(7200) }, 31);
  h.put('rep-start2', 'admin', 31, reportSubmission(start2, itemReportBody({
    id: 'rep-start2', manifest: 'rel-multi', digest: ready.link.digest, inspector: 'detective-ding-two',
    signedAt: at(31), items: [itemResult('startup')] })));
  const reeval = h.view('evaluate-inspection', { release: 'rel-multi' }, 32, 'controller');
  assert.deepEqual(reeval.chosen, ['rep-fmt', 'rep-iso', 'rep-start2']);
  const reissued = h.put('cert-2', 'controller', 32, certifyMaterial('rel-multi', reeval.fingerprint, '重新签发'));
  assert.equal(reissued.reissued, true);
  const dossier = h.view('inspection-dossier', { release: 'rel-multi' }, 33);
  assert.equal(dossier.eligible, true);
  assert.deepEqual(dossier.certifications.map((c) => c.status), ['invalidated', 'active']);
  assert.equal(dossier.certifications[0].invalidated.code, 'report-withdrawn');
  assert.equal(h.view('inspection-reports', { release: 'rel-multi', withdrawn: true }, 33).items[0].id, 'rep-start');
  assert.equal(h.inspect().status, 'consistent');
});

test('withdrawing the supplier credential invalidates an itemized certification and blocks re-certify', (t) => {
  const h = harness(t);
  const ready = certifiedLink(h);
  const withdrawn = h.put('withdraw-sup', 'admin', 13, { kind: 'withdraw-key', key: ready.sup.id, reason: '供应方撤信' });
  assert.deepEqual(withdrawn.releases, ['rel-multi']);
  const dossier = h.view('inspection-dossier', { release: 'rel-multi' }, 14);
  assert.equal(dossier.eligible, false);
  assert.equal(dossier.certifications[0].status, 'invalidated');
  assert.equal(h.inspect().status, 'consistent');
  const reeval = h.view('evaluate-inspection', { release: 'rel-multi' }, 14, 'controller');
  assert.equal(reeval.compliant, true);
  assert.throws(() => h.put('cert-retry', 'controller', 15, certifyMaterial('rel-multi', reeval.fingerprint)),
    { code: 'key_withdrawn' });
});

test('withdrawing a shared grant invalidates every dependent certification but keeps archives', (t) => {
  const h = harness(t, twoFamilyRoster());
  const supLink = h.key('sup-link', 'supplier');
  const supRadio = h.key('sup-radio', 'supplier', 'radio-bench');
  const iso = h.key('iso-unit');
  const fmt = h.key('fmt-unit');
  const start = h.key('start-unit');
  h.rule('rule-link', linkRule());
  h.rule('rule-radio', ruleMaterial([
    { family: 'radio-bench', items: ['isolation', 'format', 'startup'], conflicts: [] },
  ]));
  h.grant('grant-iso-shared', iso, { person: 'detective-yi', items: ['isolation'], families: ['link-bench', 'radio-bench'] });
  h.grant('grant-fmt', fmt, { person: 'detective-bing', items: ['format'], families: ['link-bench', 'radio-bench'] });
  h.grant('grant-start', start, { person: 'detective-ding', items: ['startup'], families: ['link-bench', 'radio-bench'] });

  const link = manifestRegistration('rel-multi', 4, supLink);
  const radio = manifestRegistration('rel-radio', 1, supRadio, { manifest: { family: 'radio-bench' } });
  h.put('rel-multi', 'admin', 8, link.action);
  h.put('rel-radio', 'admin', 8, radio.action);
  threeReports(h, link, [iso, fmt, start]);
  h.put('rep-r-iso', 'admin', 10, reportSubmission(iso, itemReportBody({
    id: 'rep-r-iso', manifest: 'rel-radio', digest: radio.digest, inspector: 'detective-yi', items: [itemResult('isolation')] })));
  h.put('rep-r-fmt', 'admin', 10, reportSubmission(fmt, itemReportBody({
    id: 'rep-r-fmt', manifest: 'rel-radio', digest: radio.digest, inspector: 'detective-bing', items: [itemResult('format')] })));
  h.put('rep-r-start', 'admin', 10, reportSubmission(start, itemReportBody({
    id: 'rep-r-start', manifest: 'rel-radio', digest: radio.digest, inspector: 'detective-ding', items: [itemResult('startup')] })));
  const fpLink = h.view('evaluate-inspection', { release: 'rel-multi' }, 11, 'controller').fingerprint;
  const fpRadio = h.view('evaluate-inspection', { release: 'rel-radio' }, 11, 'controller').fingerprint;
  h.put('cert-link', 'controller', 12, certifyMaterial('rel-multi', fpLink));
  h.put('cert-radio', 'controller', 12, certifyMaterial('rel-radio', fpRadio));

  const withdrawn = h.put('withdraw-grant', 'admin', 13,
    { kind: 'withdraw-grant', grant: 'grant-iso-shared', reason: '核准范围被撤回' });
  assert.deepEqual(withdrawn.releases.sort(), ['rel-multi', 'rel-radio']);
  assert.equal(withdrawn.invalidated.length, 2);
  assert.equal(h.view('inspection-dossier', { release: 'rel-multi' }, 14).eligible, false);
  assert.equal(h.view('inspection-dossier', { release: 'rel-radio' }, 14).eligible, false);
  const dossier = h.view('inspection-dossier', { release: 'rel-radio' }, 14);
  assert.ok(dossier.reports.every((row) => row.signatureVerified));
  assert.equal(h.view('inspection-reports', { grant: 'grant-iso-shared' }, 14).total, 2);
  assert.equal(h.inspect().status, 'consistent');
});

test('alias operation and view names route to the same inspection machinery', (t) => {
  const h = harness(t);
  const sup = h.key('sup-link', 'supplier');
  const iso = h.key('iso-unit');
  h.submit('rule-alias', 'admin', 6, { kind: 'register-inspection-rule',
    rule: { families: [{ family: 'link-bench', items: ['isolation', 'format', 'startup'], conflicts: [] }], note: '别名规则' } });
  h.submit('grant-alias', 'admin', 7, { kind: 'register-inspector', key: iso.id, unit: '单位甲',
    tester: 'detective-yi', checks: ['isolation'], scopeFamilies: ['link-bench'],
    validFrom: at(7), validTo: at(7200), note: '别名核准' });
  const link = manifestRegistration('rel-alias', 1, sup);
  h.submit('rel-alias', 'admin', 8, { kind: 'register-release', artifact: link.action.artifact });
  const body = itemReportBody({ id: 'rep-alias', manifest: 'rel-alias', digest: link.digest,
    inspector: 'detective-yi', items: [itemResult('isolation')] });
  h.submit('rep-alias', 'admin', 10, { kind: 'accept-report', receipt: reportSubmission(iso, body).report });
  const fmt = h.key('fmt-unit', 'inspector', 'link-bench', 10);
  const start = h.key('start-unit', 'inspector', 'link-bench', 10);
  h.grant('grant-fmt', fmt, { person: 'detective-bing', items: ['format'], starts: at(10), ends: at(7200) }, 10);
  h.grant('grant-start', start, { person: 'detective-ding', items: ['startup'], starts: at(10), ends: at(7200) }, 10);
  h.put('rep-fmt', 'admin', 10, reportSubmission(fmt, itemReportBody({ id: 'rep-fmt', manifest: 'rel-alias', digest: link.digest,
    inspector: 'detective-bing', signedAt: at(10), items: [itemResult('format')] })));
  h.put('rep-start', 'admin', 10, reportSubmission(start, itemReportBody({ id: 'rep-start', manifest: 'rel-alias', digest: link.digest,
    inspector: 'detective-ding', signedAt: at(10), items: [itemResult('startup')] })));
  const fp = h.view('evaluate-inspection', { release: 'rel-alias' }, 11, 'controller').fingerprint;
  const cert = h.submit('cert-alias', 'controller', 12, { kind: 'approve-release', releaseId: 'rel-alias',
    scopeFingerprint: fp, note: '别名签发' }).answer;
  assert.equal(cert.state, 'certified');
  const withdrawn = h.submit('w-alias', 'admin', 13,
    { kind: 'withdraw-inspection', id: 'rep-alias', reason: '别名撤回' }).answer;
  assert.equal(withdrawn.invalidated, cert.id);
  assert.equal(h.view('report-dossier', { release: 'rel-alias' }, 14).certifications[0].status, 'invalidated');
  assert.equal(h.inspect().status, 'consistent');
});

test('baseline report vocabulary (release/manifest digest/checks) aggregates under the new rules', (t) => {
  const h = harness(t);
  const sup = h.key('sup-old', 'supplier');
  const iso = h.key('ins-iso');
  const fmt = h.key('ins-fmt');
  const start = h.key('ins-start');
  h.rule('rule-old', linkRule());
  h.grant('g-iso', iso, { person: 'yi', items: ['isolation'] });
  h.grant('g-fmt', fmt, { person: 'bing', items: ['format'] });
  h.grant('g-start', start, { person: 'ding', items: ['startup'] });
  const link = manifestRegistration('rel-old', 1, sup);
  h.put('rel-old', 'admin', 8, link.action);
  const houseReport = (key, inspector, check, measurements) => {
    const body = {
      release: 'rel-old', manifest: link.digest, signedAt: at(9), inspector,
      protocol: { id: 'proc-old', version: 1 },
      checks: [{ check, passed: true }], note: '沿用旧词汇的分项报告',
      ...(measurements ? { measurements } : {}),
    };
    return reportSubmission(key, body);
  };
  h.put('old-iso', 'admin', 10, houseReport(iso, 'yi', 'isolation'));
  h.put('old-fmt', 'admin', 10, houseReport(fmt, 'bing', 'format'));
  h.put('old-start', 'admin', 10, houseReport(start, 'ding', 'startup', { latency: 18, loss: 3 }));
  const listed = h.view('inspection-reports', { release: 'rel-old' }, 11);
  assert.equal(listed.total, 3);
  const ev = h.view('evaluate-inspection', { release: 'rel-old' }, 11, 'controller');
  assert.equal(ev.compliant, true);
  assert.deepEqual(ev.required, ['isolation', 'format', 'startup']);
  h.put('cert-old', 'controller', 12, certifyMaterial('rel-old', ev.fingerprint));
  assert.equal(h.view('inspection-dossier', { release: 'rel-old' }, 13).eligible, true);
  assert.equal(h.db.audit('audit', false).status, 'verified');
  assert.equal(h.inspect().status, 'consistent');
});
