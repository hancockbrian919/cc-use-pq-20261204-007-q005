import { releaseAvailable, releaseOf } from '../catalog/releases.mjs';
import { authenticate } from '../protocol/signature.mjs';
import { ensure, fields, named, own, page } from '../protocol/value.mjs';
import { keyOf, keyValid } from '../trust/keys.mjs';
import { actorOf, releaseScope } from '../trust/scope.mjs';
import { evaluateCombination } from './engine.mjs';

function grantSummary(state, grant, at) {
  if (!grant) return null;
  return {
    id: grant.id, key: grant.key, person: grant.person, party: grant.party,
    items: grant.items, families: grant.families, starts: grant.starts, ends: grant.ends,
    windowActive: grant.starts <= at && at < grant.ends, withdrawal: grant.withdrawal,
  };
}

function reportSummaryView(state, report, at, verify = true) {
  const key = keyOf(state, report.key);
  if (verify) authenticate(report.envelope, key.publicKey, 'inspector');
  return {
    id: report.id, release: report.release, key: report.key, keyCurrent: keyValid(key, at),
    person: report.person, party: report.party, grant: grantSummary(state, state.grants?.[report.grant], at),
    protocol: report.protocol, signedAt: report.signedAt, received: report.received, actor: report.actor,
    items: report.items.map((item) => ({ check: item.check, passed: item.passed, detail: item.detail,
      metrics: item.metrics, record: item.record })),
    note: report.note, withdrawal: report.withdrawal,
    signatureVerified: true,
  };
}

/** Full re-verifiable dossier for one exact manifest: supplier binding, every
 *  received itemized report with signatures and grants, the rule evaluation
 *  and the complete certification/re-issuance history. */
export function inspectionDossier(state, actor, raw, at) {
  fields(raw, ['release']);
  const release = releaseOf(state, raw.release);
  releaseScope(state, actor, release.family);
  const supplier = keyOf(state, release.supplier);
  authenticate(release.artifact, supplier.publicKey, 'supplier');
  if (release.inspection) authenticate(release.inspection, keyOf(state, release.inspector).publicKey, 'inspector');
  const reports = release.reportIds.map((id) => {
    const report = own(state.reports, id);
    ensure(report, 'report_missing', '档案引用的分项报告不存在');
    return reportSummaryView(state, report, at);
  });
  const evaluation = evaluateCombination(state, release, at);
  const certifications = release.certifications.map((cert) => ({
    id: cert.id, sequence: cert.sequence, rule: cert.rule, fingerprint: cert.fingerprint,
    reports: cert.reports, assignment: cert.assignment, actor: cert.actor, at: cert.at, note: cert.note,
    status: cert.status, invalidated: cert.invalidated ?? null,
  }));
  return {
    id: release.id, version: release.version, manifest: release.digest, family: release.family,
    mode: release.mode ?? 'whole', received: release.received, registeredBy: release.registeredBy ?? null,
    quarantine: release.quarantine ?? null,
    supplier: { id: supplier.id, fingerprint: supplier.fingerprint, current: keyValid(supplier, at),
      withdrawal: supplier.withdrawal },
    checks: release.report ? release.report.checks : null,
    reports,
    evaluation,
    certification: release.certification ?? null,
    certifications,
    eligible: releaseAvailable(state, release),
  };
}

/** Worksheet returned to the independent approver: deterministic compliant
 *  combination (or the exact coverage/recusal obstruction) plus its fingerprint. */
export function evaluateInspectionView(state, actor, raw, at) {
  fields(raw, ['release'], ['rule', 'reports']);
  const release = releaseOf(state, raw.release);
  releaseScope(state, actor, release.family);
  const ruleId = raw.rule === undefined || raw.rule === null ? null : named(raw.rule, '检验规则');
  const selection = Array.isArray(raw.reports) ? raw.reports.map((id) => named(id, '报告代号')) : null;
  const result = evaluateCombination(state, release, at, { ruleId, selection });
  return { at, ...result };
}

export function inspectionRulesView(state, actor, raw) {
  fields(raw, [], ['family', 'after', 'limit']);
  actorOf(state, actor);
  const wanted = raw.family === undefined ? null : named(raw.family, '台架族');
  const rows = Object.values(state.rules ?? {})
    .filter((rule) => !wanted || rule.families[wanted])
    .map((rule) => ({
      id: rule.id, families: Object.keys(rule.families).sort(), note: rule.note, actor: rule.actor, at: rule.at,
      requirements: Object.fromEntries(Object.entries(rule.families).map(([family, req]) =>
        [family, { items: req.items, conflicts: req.conflicts }])),
    }));
  return page(rows, raw);
}

export function inspectionGrantsView(state, actor, raw, at) {
  fields(raw, [], ['key', 'family', 'after', 'limit']);
  actorOf(state, actor);
  const key = raw.key === undefined ? null : named(raw.key, '签名资格');
  const family = raw.family === undefined ? null : named(raw.family, '台架族');
  const rows = Object.values(state.grants ?? {})
    .filter((grant) => (!key || grant.key === key) && (!family || grant.families.includes(family)))
    .map((grant) => grantSummary(state, grant, at));
  return page(rows, raw);
}

export function inspectionReportsListView(state, actor, raw, at) {
  fields(raw, [], ['release', 'key', 'grant', 'after', 'limit', 'withdrawn']);
  actorOf(state, actor);
  const releaseId = raw.release === undefined ? null : named(raw.release, '配置版本');
  const key = raw.key === undefined ? null : named(raw.key, '签名资格');
  const grant = raw.grant === undefined ? null : named(raw.grant, '检验核准');
  const wantedWithdrawn = raw.withdrawn === undefined ? null : Boolean(raw.withdrawn);
  const rows = Object.values(state.reports ?? {})
    .filter((report) => (!releaseId || report.release === releaseId) && (!key || report.key === key) &&
      (!grant || report.grant === grant) &&
      (wantedWithdrawn === null || Boolean(report.withdrawal) === wantedWithdrawn))
    .map((report) => ({
      id: report.id, release: report.release, key: report.key, person: report.person, party: report.party,
      grant: report.grant, items: report.items.map((item) => item.check),
      signedAt: report.signedAt, received: report.received, withdrawn: report.withdrawal,
    }));
  return page(rows, raw);
}

export const dossierViewNames = {
  'inspection-dossier': inspectionDossier,
  'evaluate-inspection': evaluateInspectionView,
  'inspection-rules': inspectionRulesView,
  'inspection-grants': inspectionGrantsView,
  'inspection-reports': inspectionReportsListView,
};
