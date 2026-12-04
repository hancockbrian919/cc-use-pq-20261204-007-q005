import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  at, directory, keyPair, observation, plan, roster,
  linkRule, ruleMaterial, grantMaterial, manifestRegistration,
  itemReportBody, itemResult, reportSubmission, certifyMaterial,
} from './fixture.mjs';

const entry = fileURLToPath(new URL('../cli/bench.mjs', import.meta.url));

directory((location) => {
  const file = join(location, 'bench-inspection.sqlite');
  const run = (action, actor, args, data, exit = 0) => {
    const result = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', entry, file, action, actor, ...args], {
      input: data === undefined ? '' : JSON.stringify(data), encoding: 'utf8',
    });
    assert.equal(result.status, exit, result.stderr);
    return JSON.parse(exit === 0 ? result.stdout : result.stderr);
  };
  const put = (id, actor, seconds, action, exit = 0) => {
    const result = run('submit', actor, [at(seconds), id, '-'], action, exit);
    return exit === 0 ? result.answer : result;
  };
  const view = (actor, seconds, name, args) => run('query', actor, [at(seconds), '-'], { view: name, args });

  // 两个适用配置族：link-bench（东/西班组）与 radio-bench（北台区）
  const site = roster();
  site.families.push({ id: 'radio-bench', title: '合成无线族', latency: 40, loss: 20, sampleTimeout: 120, stationLimit: 14 });
  site.pools.push({ id: 'north', title: '北台区', family: 'radio-bench', trialLimit: 2 });
  site.people.push({ id: 'north-op', roles: ['operator'], pools: ['north'] });
  site.people.push({ id: 'north-plan', roles: ['maintainer'], pools: ['north'] });
  site.people.find((row) => row.id === 'controller').pools.push('north');
  run('init', 'admin', [at(0), 'init', '-'], site);

  const keyIds = ['sup-link', 'sup-radio', 'iso-unit', 'fmt-unit', 'start-unit', 'start2-unit', 'dual-unit',
    'bench-a', 'bench-b', 'bench-c'];
  const keys = Object.fromEntries(keyIds.map((id) => [id, keyPair(id + '-key')]));
  const purposeOf = (id) => id.startsWith('bench-') ? 'station' : id.startsWith('sup-') ? 'supplier' : 'inspector';
  const familyOfKey = (id) => id === 'sup-radio' ? 'radio-bench' : 'link-bench';
  for (const id of keyIds) {
    put(keys[id].id, 'admin', 1, {
      kind: 'register-key', purpose: purposeOf(id), family: familyOfKey(id),
      publicKey: keys[id].publicKey, starts: at(1), ends: at(7200), note: '合成签名方 ' + id,
    });
  }
  for (const id of ['bench-a', 'bench-b', 'bench-c']) {
    put(id, 'planner', 2, { kind: 'enroll-station', pool: 'east', label: '合成台架 ' + id, key: keys[id].id });
  }

  // 已核准的检验规则：覆盖三项；startup 必须与 isolation、format 分别由不同检测人回避
  put('rule-link', 'admin', 6, linkRule());
  put('rule-radio', 'admin', 6, ruleMaterial([
    { family: 'radio-bench', items: ['isolation', 'format', 'startup'], conflicts: [['isolation', 'startup']] },
  ]));

  // 管理员为独立检测方核准检验项、适用族与有效窗口；iso/fmt 单位同时获准两个配置族
  put('grant-iso', 'admin', 7, grantMaterial(keys['iso-unit'], {
    person: 'detective-yi', party: 'unit-isolation', items: ['isolation'], families: ['link-bench', 'radio-bench'] }));
  put('grant-fmt', 'admin', 7, grantMaterial(keys['fmt-unit'], {
    person: 'detective-bing', party: 'unit-format', items: ['format'], families: ['link-bench', 'radio-bench'] }));
  put('grant-start', 'admin', 7, grantMaterial(keys['start-unit'], {
    person: 'detective-ding', party: 'unit-startup', items: ['startup'], families: ['link-bench', 'radio-bench'] }));
  put('grant-start2', 'admin', 7, grantMaterial(keys['start2-unit'], {
    person: 'detective-ding-two', party: 'unit-startup-backup', items: ['startup'], families: ['link-bench'] }));
  put('grant-dual', 'admin', 7, grantMaterial(keys['dual-unit'], {
    person: 'detective-shuang', party: 'unit-two-qualified', items: ['isolation', 'format'], families: ['link-bench'] }));

  // 配置登记先接收供应方的确切清单（尚无检验结论）
  const link = manifestRegistration('rel-multi', 4, keys['sup-link']);
  const radio = manifestRegistration('rel-radio', 1, keys['sup-radio'], { manifest: { family: 'radio-bench' } });
  const registeredLink = put('rel-multi', 'admin', 8, link.action);
  assert.equal(registeredLink.mode, 'itemized');
  assert.equal(put('rel-radio', 'admin', 8, radio.action).id, 'rel-radio');

  // 三份各自签名的分项报告，明确指向同一清单摘要、规程与实际检测内容
  const report = (request, keyId, id, manifest, digest, inspector, check, seconds = 10, signedSeconds = 9, extra = {}) =>
    put(request, 'admin', seconds, reportSubmission(keys[keyId], itemReportBody({
      id, manifest, digest, inspector, signedAt: at(signedSeconds), items: [itemResult(check, true, extra)],
    })));
  report('rep-iso', 'iso-unit', 'rep-iso', 'rel-multi', link.digest, 'detective-yi', 'isolation');
  report('rep-fmt', 'fmt-unit', 'rep-fmt', 'rel-multi', link.digest, 'detective-bing', 'format');
  report('rep-start', 'start-unit', 'rep-start', 'rel-multi', link.digest, 'detective-ding', 'startup');
  report('rep-r-iso', 'iso-unit', 'rep-r-iso', 'rel-radio', radio.digest, 'detective-yi', 'isolation');
  report('rep-r-fmt', 'fmt-unit', 'rep-r-fmt', 'rel-radio', radio.digest, 'detective-bing', 'format');
  report('rep-r-start', 'start-unit', 'rep-r-start', 'rel-radio', radio.digest, 'detective-ding', 'startup');

  // 中心核算：材料未齐时不给指纹结论
  const partial = view('controller', 11, 'evaluate-inspection', { release: 'rel-multi' });
  assert.equal(partial.compliant, true); // 三份已齐
  assert.deepEqual(partial.chosen, ['rep-fmt', 'rep-iso', 'rep-start']);
  assert.deepEqual(partial.persons.sort(), ['detective-bing', 'detective-ding', 'detective-yi']);

  // 签发范围指纹必须与核算一致，且只有独立批准人可办理
  const badFp = put('cert-bad', 'controller', 12, certifyMaterial('rel-multi', 'f'.repeat(64)), 1);
  assert.equal(badFp.code, 'certification_fingerprint');
  const adminCert = put('cert-admin', 'admin', 12, certifyMaterial('rel-multi', partial.fingerprint), 1);
  assert.equal(adminCert.code, 'scope');
  const cert = put('cert-link', 'controller', 12, certifyMaterial('rel-multi', partial.fingerprint, '逐项核对覆盖与回避'));
  assert.equal(cert.state, 'certified');
  assert.equal(cert.sequence, 1);
  const radioEval = view('controller', 12, 'evaluate-inspection', { release: 'rel-radio' });
  assert.equal(radioEval.compliant, true);
  assert.equal(put('cert-radio', 'controller', 12, certifyMaterial('rel-radio', radioEval.fingerprint)).id, 'cert-radio');

  // 具备两项资质的单位补交一份双项报告；同一报告编号重复提交被拒
  const dualBody = itemReportBody({
    id: 'rep-dual', manifest: 'rel-multi', digest: link.digest, inspector: 'detective-shuang', signedAt: at(12),
    items: [itemResult('isolation'), itemResult('format')], note: '同一单位持两项资质的合并分项记录',
  });
  const dualAccepted = put('rep-dual', 'admin', 13, reportSubmission(keys['dual-unit'], dualBody));
  assert.deepEqual(dualAccepted.items, ['isolation', 'format']);
  const duplicate = put('rep-dual-again', 'admin', 13, reportSubmission(keys['dual-unit'], dualBody), 1);
  assert.equal(duplicate.code, 'report_duplicate');

  // 班组据此提交并批准工作单，试点台架走真实预装、试启、回证与确认
  const prepared = put('work-multi', 'planner', 14, plan('rel-multi'));
  put('approval-multi', 'controller', 15, { kind: 'approve-plan', plan: 'work-multi', fingerprint: prepared.fingerprint, note: '检验组合已核准' });
  const early = put('early-b', 'operator', 20,
    { kind: 'stage', plan: 'work-multi', station: 'bench-b', files: link.files }, 1);
  assert.equal(early.code, 'pilot_only');
  const staged = put('stage-a', 'operator', 20,
    { kind: 'stage', plan: 'work-multi', station: 'bench-a', files: link.files });
  assert.equal(staged.slot, 'b');
  const started = put('trial-a', 'operator', 21,
    { kind: 'activate', plan: 'work-multi', station: 'bench-a', stage: 'stage-a' });
  put('obs-latency', 'operator', 23, observation(keys['bench-a'], started, 'rel-multi', 'latency', 23, { value: 17 }));
  put('obs-profile', 'operator', 24, observation(keys['bench-a'], started, 'rel-multi', 'profile', 22, { manifest: link.digest, isolated: true }));
  put('obs-loss', 'operator', 24, observation(keys['bench-a'], started, 'rel-multi', 'loss', 24, { value: 1 }));
  const confirmed = put('confirm-a', 'controller', 26,
    { kind: 'confirm', station: 'bench-a', trial: started.trial, nonce: started.nonce, note: '独立确认实况' });
  assert.equal(confirmed.floor, 4);
  const expanded = put('expand-multi', 'controller', 27, { kind: 'expand-plan', plan: 'work-multi', note: '试点全部通过' });
  assert.equal(expanded.state, 'expanded');
  put('stage-b', 'operator', 28, { kind: 'stage', plan: 'work-multi', station: 'bench-b', files: link.files });
  const before = run('audit', 'audit', []);

  // 关键启动报告被撤回：原签发依据失效，工作单冻结，在装/试启台架按实际状态收敛
  const withdrawn = put('withdraw-start', 'admin', 29,
    { kind: 'withdraw-report', report: 'rep-start', reason: '关键启动检测报告被原单位撤回' });
  assert.equal(withdrawn.invalidated, 'cert-link');
  assert.equal(withdrawn.alternative, false);
  assert.deepEqual(withdrawn.work, ['work-multi']);
  assert.deepEqual(withdrawn.stations.map((row) => row.changes[0].status), ['rolled-back', 'cancelled']);

  const nowStation = view('audit', 30, 'station', { station: 'bench-a' });
  const dossierAfter = view('audit', 30, 'inspection-dossier', { release: 'rel-multi' });
  const history = run('as-of', 'audit', [String(before.seq), at(28), '-'], { view: 'station', args: { station: 'bench-a' } });
  assert.equal(nowStation.boot, staged.boot);
  assert.equal(nowStation.floor, confirmed.floor);
  assert.equal(history.data.boot, confirmed.boot);
  assert.equal(dossierAfter.eligible, false);
  assert.equal(dossierAfter.certification, null);
  assert.deepEqual(dossierAfter.certifications.map((cert) => cert.status), ['invalidated']);
  assert.ok(dossierAfter.reports.every((row) => row.signatureVerified));
  assert.equal(dossierAfter.reports.find((row) => row.id === 'rep-start').withdrawal?.reason, '关键启动检测报告被原单位撤回');

  // 另一独立单位提交合格的启动判断，独立人员按新组合重新签发；旧工作单仍冻结并保留原依据
  const start2Body = itemReportBody({
    id: 'rep-start2', manifest: 'rel-multi', digest: link.digest, inspector: 'detective-ding-two', signedAt: at(30),
    items: [itemResult('startup', true, { detail: '另一独立单位按同一规程复核启动质量' })],
  });
  put('rep-start2', 'admin', 31, reportSubmission(keys['start2-unit'], start2Body));
  const reeval = view('controller', 32, 'evaluate-inspection', { release: 'rel-multi' });
  assert.equal(reeval.compliant, true);
  assert.deepEqual(reeval.chosen, ['rep-fmt', 'rep-iso', 'rep-start2']);
  const reissued = put('cert-link-2', 'controller', 32,
    certifyMaterial('rel-multi', reeval.fingerprint, '存在另一组合格材料，独立人员办理重新签发'));
  assert.equal(reissued.reissued, true);
  assert.deepEqual(reissued.reports, ['rep-fmt', 'rep-iso', 'rep-start2']);

  const dossierNow = view('audit', 33, 'inspection-dossier', { release: 'rel-multi' });
  assert.equal(dossierNow.eligible, true);
  assert.deepEqual(dossierNow.certifications.map((cert) => cert.status), ['invalidated', 'active']);
  assert.equal(dossierNow.certifications[0].invalidated.code, 'report-withdrawn');
  const oldPlan = view('audit', 33, 'plan', { plan: 'work-multi' });
  assert.equal(oldPlan.status, 'frozen');
  assert.equal(oldPlan.approval.actor, 'controller');
  assert.equal(oldPlan.freeze.cause, 'report-withdrawn');
  const custody = view('audit', 33, 'slot-custody', { station: 'bench-a', slot: 'b' });
  assert.equal(custody.basis, 'reviewed-trial');
  assert.equal(custody.plan, 'work-multi');
  assert.equal(custody.proof.verified, true);
  assert.equal(custody.usableRelease, true);
  const oldProof = view('audit', 33, 'trial-proof', { plan: 'work-multi', station: 'bench-a' });
  assert.equal(oldProof.verified, true);
  assert.equal(oldProof.status, 'confirmed');
  const rules = view('audit', 33, 'inspection-rules', {});
  assert.equal(rules.total, 2);
  const grants = view('audit', 33, 'inspection-grants', { family: 'radio-bench' });
  assert.ok(grants.items.every((row) => row.families.includes('radio-bench')));
  const reportList = view('audit', 33, 'inspection-reports', { release: 'rel-multi', limit: 50 });
  assert.equal(reportList.total, 5); // iso/fmt/start/dual/start2

  // 重新签发后，班组可就同一版本另行立项、核准并重新预装
  const work2 = put('work-multi-2', 'planner', 34, plan('rel-multi', { pilots: ['bench-b'], starts: at(40), ends: at(400) }));
  put('approval-multi-2', 'controller', 35, { kind: 'approve-plan', plan: 'work-multi-2', fingerprint: work2.fingerprint, note: '重新签发后另行核准' });
  const restaged = put('stage-b2', 'operator', 40,
    { kind: 'stage', plan: 'work-multi-2', station: 'bench-b', files: link.files });
  assert.equal(restaged.station, 'bench-b');
  assert.equal(restaged.slot, 'b');

  const inspect = run('inspect', 'audit', []);
  assert.equal(inspect.status, 'consistent', JSON.stringify(inspect.issues));
  const audit = run('audit', 'audit', []);
  assert.equal(audit.status, 'verified');
  const archiveCheck = run('as-of', 'audit', [String(before.seq), at(28), '-'],
    { view: 'inspection-dossier', args: { release: 'rel-multi' } });
  assert.equal(archiveCheck.data.certification, 'cert-link');
  assert.equal(archiveCheck.data.eligible, true);

  console.log(JSON.stringify({
    rules: rules.total, grants: grants.total, reports: reportList.total,
    firstCert: cert.id, reissue: reissued.id, withdrawnBasis: withdrawn.invalidated,
    convergence: withdrawn.stations.map((row) => ({ station: row.id, status: row.changes[0].status })),
    frozenPlan: oldPlan.id, frozenCause: oldPlan.freeze.cause,
    oldBasisVerified: oldProof.verified, custodyBasis: custody.basis,
    newWork: work2.id, restaged: restaged.slot,
    inspect: inspect.status, auditSeq: audit.seq, historicalCert: archiveCheck.data.certification,
  }));
});
