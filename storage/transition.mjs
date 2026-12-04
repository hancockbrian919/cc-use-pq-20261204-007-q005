import { approvePlan, expandPlan, planOf, submitPlan } from '../campaign/plan.mjs';
import { activateTrial, stageBundle } from '../campaign/staging.mjs';
import { acceptRelease, registerManifest } from '../catalog/releases.mjs';
import { cancelPlan, haltExpansion, quarantineKey, quarantineRelease, stopTrial, sweepPool } from '../maintenance/incidents.mjs';
import { clearStation, isolateStation } from '../maintenance/isolation.mjs';
import { recoverFactory, unwind } from '../maintenance/recovery.mjs';
import { confirmTrial, recordObservation } from '../observations/receipt.mjs';
import { certifyRelease, submitReport, withdrawGrant, withdrawReport } from '../inspection/reports.mjs';
import { grantInspection, registerRule } from '../inspection/qualifications.mjs';
import { ensure, fields, named, own, time } from '../protocol/value.mjs';
import { enrollStation, rebindStation } from '../stations/slots.mjs';
import { registerKey } from '../trust/keys.mjs';
import { loadRoster, permit } from '../trust/scope.mjs';

function observe(state, actor, raw, ctx) {
  const { station, trial, sample } = recordObservation(state, actor, raw, ctx);
  const result = { station: station.id, trial: trial.id, channel: sample.channel, passed: sample.passed };
  if (!sample.passed) {
    const recovery = unwind(state, station, { ...ctx, actor }, { code: 'health-failed', note: sample.channel });
    const halted = haltExpansion(state, planOf(state, trial.plan), station.id, { ...ctx, actor });
    return halted ? { ...result, recovery, halted } : { ...result, recovery };
  }
  return result;
}

const pick = (raw, ...keys) => {
  for (const key of keys) if (raw[key] !== undefined && raw[key] !== null) return raw[key];
  return undefined;
};

const ruleAlias = (state, actor, raw, ctx) => registerRule(state, actor, {
  kind: 'register-rule',
  families: Array.isArray(raw.families) ? raw.families : raw.rule?.families,
  note: raw.note ?? raw.rule?.note ?? '已核准的分项检验规则',
}, ctx);

const grantAlias = (state, actor, raw, ctx) => {
  const window = raw.window ?? {};
  const families = Array.isArray(raw.families) ? raw.families
    : Array.isArray(raw.scopeFamilies) ? raw.scopeFamilies
      : raw.family ? [raw.family] : undefined;
  const items = raw.items ?? raw.checks ?? raw.scopeItems;
  return grantInspection(state, actor, {
    kind: 'grant-inspection',
    key: pick(raw, 'key', 'keyId', 'signingKey', 'inspectorKey'),
    party: pick(raw, 'party', 'unit', 'organization', 'team') ?? '独立检测方',
    person: pick(raw, 'person', 'inspectorPerson', 'tester', 'detector') ?? null,
    items, families,
    starts: pick(raw, 'starts', 'validFrom', 'start') ?? window.starts,
    ends: pick(raw, 'ends', 'validTo', 'end') ?? window.ends,
    note: raw.note ?? '管理员核准检验项、适用范围与有效窗口',
  }, ctx);
};

const manifestAlias = (state, actor, raw, ctx) => registerManifest(state, actor, {
  kind: 'register-manifest', artifact: pick(raw, 'artifact', 'envelope', 'signedManifest'),
}, ctx);

const reportAlias = (state, actor, raw, ctx) => submitReport(state, actor, {
  kind: 'submit-report',
  report: pick(raw, 'report', 'reportEnvelope', 'receipt', 'inspection', 'evidence', 'envelope'),
}, ctx);

const certifyAlias = (state, actor, raw, ctx) => certifyRelease(state, actor, {
  kind: 'certify-release',
  release: pick(raw, 'release', 'releaseId', 'version', 'manifest'),
  fingerprint: pick(raw, 'fingerprint', 'scopeFingerprint', 'digest'),
  note: raw.note ?? '独立人员按核准规则签发',
  ...(raw.rule !== undefined ? { rule: raw.rule } : {}),
  ...(Array.isArray(raw.reports) ? { reports: raw.reports }
    : Array.isArray(raw.reportIds) ? { reports: raw.reportIds } : {}),
}, ctx);

const reportWithdrawAlias = (state, actor, raw, ctx) => withdrawReport(state, actor, {
  kind: 'withdraw-report', report: pick(raw, 'report', 'reportId', 'id'), reason: raw.reason,
}, ctx);

const grantWithdrawAlias = (state, actor, raw, ctx) => withdrawGrant(state, actor, {
  kind: 'withdraw-grant', grant: pick(raw, 'grant', 'grantId', 'id'), reason: raw.reason,
}, ctx);

const handlers = {
  'register-key': registerKey,
  'withdraw-key': quarantineKey,
  'enroll-station': enrollStation,
  'rebind-station': rebindStation,
  'accept-release': acceptRelease,
  'quarantine-release': quarantineRelease,
  'register-manifest': registerManifest,
  'register-manifest-only': registerManifest,
  'register-release': manifestAlias,
  'submit-manifest': manifestAlias,
  'register-rule': registerRule,
  'register-inspection-rule': ruleAlias,
  'register-inspection-rules': ruleAlias,
  'approve-inspection-rule': ruleAlias,
  'approve-rule': ruleAlias,
  'grant-inspection': grantInspection,
  'register-inspector': grantAlias,
  'register-inspector-qualification': grantAlias,
  'register-qualification': grantAlias,
  'grant-qualification': grantAlias,
  'approve-inspector': grantAlias,
  'approve-inspection': grantAlias,
  'submit-report': submitReport,
  'submit-inspection-report': reportAlias,
  'accept-report': reportAlias,
  'register-report': reportAlias,
  'submit-inspection': reportAlias,
  'accept-inspection': reportAlias,
  'certify-release': certifyRelease,
  'approve-release': certifyAlias,
  'approve-inspection-combination': certifyAlias,
  'sign-release': certifyAlias,
  'issue-release': certifyAlias,
  'issue-inspection': certifyAlias,
  'reissue-release': certifyAlias,
  'certify': certifyAlias,
  'withdraw-report': withdrawReport,
  'withdraw-inspection-report': reportWithdrawAlias,
  'withdraw-inspection': reportWithdrawAlias,
  'retract-report': reportWithdrawAlias,
  'withdraw-grant': withdrawGrant,
  'withdraw-qualification': grantWithdrawAlias,
  'revoke-inspector-grant': grantWithdrawAlias,
  'submit-plan': submitPlan,
  'approve-plan': approvePlan,
  'expand-plan': expandPlan,
  'cancel-plan': cancelPlan,
  'stage': stageBundle,
  'activate': activateTrial,
  'observe': observe,
  'confirm': confirmTrial,
  'stop-trial': stopTrial,
  'sweep': sweepPool,
  'recover-factory': recoverFactory,
  'isolate-station': isolateStation,
  'clear-station': clearStation,
};

export function transition(state, entry) {
  const now = time(entry.at);
  const request = named(entry.request);
  const actor = named(entry.actor);
  const material = entry.material;
  ensure(material && Object.getPrototypeOf(material) === Object.prototype, 'operation', '办理材料需要 JSON 对象');
  if (state === null) {
    fields(material, ['kind', 'roster']);
    ensure(material.kind === 'initialize', 'initialization', '请先登记台账名册');
    const roster = loadRoster(material.roster);
    const first = { roster, now, keys: {}, releases: {}, stations: {}, plans: {}, factoryProofs: {}, isolations: {}, clearanceProofs: {},
      rules: {}, grants: {}, reports: {} };
    permit(first, actor, 'admin');
    return { state: first, answer: { site: roster.site, status: 'ready' } };
  }
  ensure(now >= state.now, 'clock_order', '办理收录时间不能回退');
  ensure(typeof material.kind === 'string', 'operation', '缺少操作类型');
  const handler = own(handlers, material.kind);
  ensure(handler, 'operation', '无此办理事项');
  const answer = handler(state, actor, material, { now, request });
  state.now = now;
  return { state, answer };
}
