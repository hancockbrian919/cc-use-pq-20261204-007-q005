import { releaseOf } from '../catalog/releases.mjs';
import { impact } from '../maintenance/incidents.mjs';
import { parseEnvelope, authenticate } from '../protocol/signature.mjs';
import { digest, ensure, fields, indexed, named, phrase } from '../protocol/value.mjs';
import { keyOf, keyValid } from '../trust/keys.mjs';
import { permit, permitFamilyController, familyOf } from '../trust/scope.mjs';
import {
  evaluateCombination, invalidateCurrentCert, parseReportBody, requireCompliant,
} from './engine.mjs';
import { grantOf, markGrantWithdrawn } from './qualifications.mjs';

function matchingGrant(state, key, body, release, signedAt, now) {
  const matches = Object.values(state.grants ?? {}).filter((grant) =>
    grant.key === key.id && !grant.withdrawal &&
    grant.starts <= signedAt && signedAt < grant.ends &&
    grant.starts <= now && now < grant.ends &&
    grant.families.includes(release.family) &&
    body.items.every((item) => grant.items.includes(item.check)) &&
    (!grant.person || grant.person === body.inspector));
  matches.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return matches[0] ?? null;
}

/** Receive one separately signed, itemized inspection report bound to the
 *  exact registered manifest, procedure and recorded inspection content. */
export function submitReport(state, actor, raw, ctx) {
  fields(raw, ['kind'], ['report', 'receipt', 'inspection', 'evidence', 'envelope']);
  permit(state, actor, 'admin');
  const envelope = parseEnvelope(raw.report ?? raw.receipt ?? raw.inspection ?? raw.evidence ?? raw.envelope);
  const body = parseReportBody(envelope.body);
  const release = state.releases[body.manifest];
  ensure(release, 'report_binding', '检测报告必须指向已登记的确切清单');
  ensure(release.id === body.manifest && release.digest === body.digest,
    'report_binding', '检测报告必须指向已登记的确切清单与摘要');
  ensure(!state.reports[body.id], 'report_duplicate', '检测报告编号已收录，重复或同源重报不能虚增独立性');
  const key = keyOf(state, envelope.key);
  ensure(key.purpose === 'inspector', 'key_scope', '分项报告须由独立检验签名资格签署');
  const signedAt = body.signedAt;
  ensure(signedAt <= ctx.now, 'report_time', '报告签署时间不能晚于收录时间');
  ensure(keyValid(key, signedAt) && keyValid(key, ctx.now), 'key_inactive', '签名资格在签署或收录时无效');
  authenticate(envelope, key.publicKey, 'inspector');
  const grant = matchingGrant(state, key, body, release, signedAt, ctx.now);
  ensure(grant, 'grant_scope', '该检测方未获核准所签检验项、适用配置族或有效窗口');
  const supplier = keyOf(state, release.supplier);
  ensure(key.id !== release.supplier && key.fingerprint !== supplier.fingerprint,
    'report_independence', '供应方不能用自己的报告凑足独立检测');
  const family = familyOf(state, release.family);
  for (const item of body.items) {
    if (item.passed && item.metrics) {
      ensure((item.metrics.latency ?? 0) <= family.latency && (item.metrics.loss ?? 0) <= family.loss,
        'report_result', '分项检测度量未达到台架族阈值');
    }
  }
  if (body.measurements) {
    ensure((body.measurements.latency ?? 0) <= family.latency && (body.measurements.loss ?? 0) <= family.loss,
      'report_result', '检测度量未达到台架族阈值');
  }
  const record = {
    id: body.id, release: release.id, digest: body.digest, key: key.id, fingerprint: key.fingerprint,
    grant: grant.id, person: grant.person ?? body.inspector, party: body.party ?? grant.party ?? null,
    protocol: body.protocol, signedAt, received: ctx.now, actor,
    items: body.items, note: body.note, body, envelope, withdrawal: null,
  };
  state.reports[record.id] = record;
  release.reportIds.push(record.id);
  return {
    id: record.id, release: release.id, grant: grant.id, person: record.person,
    party: record.party, protocol: record.protocol,
    items: body.items.map((item) => item.check), received: ctx.now,
  };
}

/** Independent controller confirms the deterministic coverage/recusal
 *  combination fingerprint and issues (or re-issues) the release certification. */
export function certifyRelease(state, actor, raw, ctx) {
  fields(raw, ['kind', 'release', 'fingerprint', 'note'], ['rule', 'reports']);
  const release = releaseOf(state, named(raw.release, '配置版本'));
  permitFamilyController(state, actor, release.family);
  ensure(actor !== release.registeredBy, 'certification_independent', '签发人须独立于清单收录管理员');
  ensure(release.mode === 'itemized', 'certification_mode', '整份报告版本随 accept-release 直接生效');
  ensure(!release.quarantine, 'release_quarantined', '配置版本已隔离，不能签发检验组合');
  const supplierKey = keyOf(state, release.supplier);
  ensure(!supplierKey.withdrawal, 'key_withdrawn', '供应方签名资格已撤回，须以新清单重新登记');
  const current = release.certification
    ? (release.certifications ?? []).find((cert) => cert.id === release.certification)
    : null;
  ensure(!current || current.status !== 'active', 'certification_active', '该版本已有有效签发，撤回原依据后才可重新签发');
  const fingerprint = digest(raw.fingerprint);
  const selection = Array.isArray(raw.reports) ? raw.reports.map((id) => named(id, '报告代号')) : null;
  const ruleId = raw.rule === undefined || raw.rule === null ? null : named(raw.rule, '检验规则');
  const result = requireCompliant(state, release, ctx.now, { ruleId, selection });
  ensure(fingerprint === result.fingerprint, 'certification_fingerprint', '签发范围指纹与中心核算结果不符');
  const participants = new Set(result.reports.flatMap((report) => [report.key, report.person]));
  ensure(!participants.has(actor), 'certification_independent', '签发人不得同时是组合中的检测来源');
  const cert = {
    id: ctx.request, release: release.id, rule: result.rule, fingerprint: result.fingerprint,
    reports: result.chosen, assignment: result.assignment, selection,
    actor, at: ctx.now, note: phrase(raw.note, 240), status: 'active',
    sequence: release.certifications.length + 1,
  };
  release.certifications.push(cert);
  release.certification = cert.id;
  return {
    id: cert.id, release: release.id, state: 'certified', reissued: cert.sequence > 1,
    sequence: cert.sequence, rule: cert.rule, fingerprint: cert.fingerprint,
    reports: cert.reports, persons: result.persons, sources: result.sources,
  };
}

/** Withdraw one key report: break the current certification when it relies on
 *  it, propagate safe convergence to work orders/stations, and report whether
 *  another compliant combination already exists for re-issuance. */
export function withdrawReport(state, actor, raw, ctx) {
  fields(raw, ['kind', 'reason'], ['report', 'reportId', 'id']);
  permit(state, actor, 'admin');
  const reportId = named(raw.report ?? raw.reportId ?? raw.id, '检测报告');
  const report = indexed(state.reports, reportId, 'report', '检测报告');
  ensure(!report.withdrawal, 'report_withdrawn', '该检测报告已经撤回');
  const reason = phrase(raw.reason, 240);
  report.withdrawal = { actor, at: ctx.now, reason };
  const release = releaseOf(state, report.release);
  const invalidated = invalidateCurrentCert(state, release, [report.id], actor, ctx.now, reason, 'report-withdrawn');
  const cause = { code: 'report-withdrawn', note: reason };
  const effect = invalidated
    ? impact(state, actor, ctx, cause, new Set([release.id]))
    : { work: [], stations: [] };
  const alternative = evaluateCombination(state, release, ctx.now).compliant;
  return { report: report.id, release: release.id, invalidated, alternative, ...effect };
}

/** Withdraw an inspection qualification: every report issued under it loses
 *  current standing; all affected releases are reassessed and converged. */
export function withdrawGrant(state, actor, raw, ctx) {
  fields(raw, ['kind', 'reason'], ['grant', 'grantId', 'id']);
  permit(state, actor, 'admin');
  const grant = grantOf(state, raw.grant ?? raw.grantId ?? raw.id);
  markGrantWithdrawn(state, grant, actor, ctx.now, phrase(raw.reason, 240));
  const reason = grant.withdrawal.reason;
  const reportIds = Object.values(state.reports ?? {})
    .filter((report) => report.grant === grant.id && !report.withdrawal)
    .map((report) => report.id)
    .sort();
  const releaseIds = [...new Set(reportIds.map((id) => state.reports[id].release))].sort();
  const invalidated = [];
  for (const releaseId of releaseIds) {
    const release = state.releases[releaseId];
    const certId = invalidateCurrentCert(state, release, reportIds, actor, ctx.now, reason, 'grant-withdrawn');
    if (certId) invalidated.push({ release: releaseId, certification: certId });
  }
  const cause = { code: 'grant-withdrawn', note: reason };
  const effect = releaseIds.length ? impact(state, actor, ctx, cause, new Set(releaseIds)) : { work: [], stations: [] };
  const alternatives = Object.fromEntries(releaseIds.map((releaseId) => [
    releaseId, evaluateCombination(state, state.releases[releaseId], ctx.now).compliant,
  ]));
  return { grant: grant.id, reports: reportIds, releases: releaseIds, invalidated, alternatives, ...effect };
}
