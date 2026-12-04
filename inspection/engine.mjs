import { digest, ensure, flag, int, named, option, phrase, stamp, time } from '../protocol/value.mjs';

export const ITEM_CHECKS = ['isolation', 'format', 'startup'];
export const maxRuleFamilies = 20;
export const maxConflicts = 6;

export function checkOrder(check) {
  const index = ITEM_CHECKS.indexOf(check);
  ensure(index >= 0, 'check_unknown', '检验项不在已核准目录内');
  return index;
}

export function normalizeItems(items) {
  return [...new Set(items)].sort((a, b) => checkOrder(a) - checkOrder(b));
}

function conflictPairOf(pair) {
  if (Array.isArray(pair)) return pair;
  if (pair && typeof pair === 'object') return [pair.a ?? pair.left ?? pair.first, pair.b ?? pair.right ?? pair.second];
  return null;
}

function parseConflictPair(pair, required) {
  const cells = conflictPairOf(pair);
  ensure(Array.isArray(cells) && cells.length === 2, 'rule_conflict', '回避关系须由两个检验项组成');
  const [a, b] = cells.map((row) => option(row, ITEM_CHECKS));
  ensure(a !== b, 'rule_conflict', '相互回避的检验项不能相同');
  ensure(required.includes(a) && required.includes(b), 'rule_conflict', '回避关系只能针对规则要求覆盖的检验项');
  return [a, b].sort((left, right) => checkOrder(left) - checkOrder(right));
}

export function parseRuleFamily(raw, knownFamilies) {
  ensure(raw && Object.getPrototypeOf(raw) === Object.prototype, 'object', '规则族配置需要一个 JSON 对象');
  const family = named(raw.family ?? raw.familyId ?? raw.id, '台架族');
  ensure(knownFamilies.has(family), 'family_unknown', '检验规则引用了未知台架族');
  const rawItems = raw.items ?? raw.checks ?? raw.scopeItems;
  ensure(Array.isArray(rawItems) && rawItems.length >= 1, 'rule_items', '规则至少要求一个检验项');
  const items = normalizeItems(rawItems.map((row) => option(row, ITEM_CHECKS)));
  const rawConflicts = raw.conflicts ?? raw.pairs ?? raw.avoidance ?? [];
  const conflicts = (Array.isArray(rawConflicts) ? rawConflicts : []).map((pair) => parseConflictPair(pair, items));
  const seen = new Set();
  const uniqueConflicts = conflicts.filter((pair) => {
    const key = pair.join('|');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  ensure(uniqueConflicts.length <= maxConflicts, 'rule_conflict', '回避关系数量超出约定范围');
  return { family, items, conflicts: uniqueConflicts };
}

export function resolveRule(state, family, ruleId = null) {
  if (ruleId !== null && ruleId !== undefined) {
    const rule = state.rules?.[named(ruleId, '检验规则')];
    ensure(rule, 'rule_unknown', '已核准的检验规则不存在');
    ensure(rule.families[family], 'rule_family', '该规则不适用于此配置族');
    return rule;
  }
  const matches = Object.values(state.rules ?? {}).filter((rule) => rule.families[family]);
  ensure(matches.length > 0, 'rule_missing', '该配置族尚无已核准的检验规则');
  return matches.at(-1);
}

function optionalPhrase(value, max = 240) {
  if (value === undefined || value === null) return null;
  return phrase(value, max);
}

function parseProtocol(raw) {
  if (raw === undefined || raw === null) return { id: 'procedure-unspecified', version: 1 };
  if (typeof raw === 'string') return { id: named(raw, '规程代号'), version: 1 };
  ensure(raw && Object.getPrototypeOf(raw) === Object.prototype, 'protocol', '规程须为代号与版本对象');
  const id = named(raw.id ?? raw.code ?? raw.procedure ?? raw.name, '规程代号');
  const version = int(raw.version ?? raw.revision ?? raw.versionNumber ?? 1, 1, 1000000);
  return { id, version };
}

function parseItem(raw) {
  ensure(raw && Object.getPrototypeOf(raw) === Object.prototype, 'item', '检验条目需要一个 JSON 对象');
  const check = option(raw.check ?? raw.item ?? raw.code ?? raw.checkId, ITEM_CHECKS);
  let passed = raw.passed;
  if (typeof passed === 'string') {
    const normalized = passed.trim().toLowerCase();
    passed = ['passed', 'pass', 'ok', 'true', '合格', '通过'].includes(normalized);
  }
  ensure(typeof passed === 'boolean', 'boolean', '检测项结论须为布尔值');
  const detail = optionalPhrase(raw.detail ?? raw.finding ?? raw.description ?? raw.content ?? raw.remark);
  const recordRaw = raw.record ?? raw.recordDigest ?? raw.evidenceDigest ?? raw.recordHash;
  const record = typeof recordRaw === 'string' && /^[0-9a-f]{64}$/.test(recordRaw) ? digest(recordRaw) : null;
  let metrics = null;
  const rawMetrics = raw.metrics ?? raw.measurements;
  if (rawMetrics !== undefined && rawMetrics !== null) {
    ensure(rawMetrics && Object.getPrototypeOf(rawMetrics) === Object.prototype, 'metrics', '检测度量须为对象');
    metrics = {};
    if (Object.hasOwn(rawMetrics, 'latency')) metrics.latency = int(rawMetrics.latency, 1, 12000);
    if (Object.hasOwn(rawMetrics, 'loss')) metrics.loss = int(rawMetrics.loss, 0, 9999);
    ensure(Object.keys(metrics).length > 0, 'report_content', '检测度量不能为空');
  }
  return { check, passed: flag(passed), detail, record, metrics };
}

/** Parse a signed itemized report body. Accepts the new explicit vocabulary
 *  (id/manifest=清单代号/digest=清单摘要/items/protocol) and the earlier
 *  whole-report vocabulary (release=清单代号/manifest=清单摘要/checks). */
export function parseReportBody(raw) {
  ensure(raw && Object.getPrototypeOf(raw) === Object.prototype, 'body', '签名正文必须是 JSON 对象');
  const hashInManifest = typeof raw.manifest === 'string' && /^[0-9a-f]{64}$/.test(raw.manifest);
  const manifestDigest = digest(hashInManifest ? raw.manifest : (raw.digest ?? raw.manifestDigest ?? raw.manifestHash));
  const manifest = named(hashInManifest
    ? (raw.release ?? raw.manifestId ?? raw.listId ?? raw.list)
    : (raw.manifest ?? raw.release ?? raw.manifestId), '清单代号');
  const id = named(raw.id ?? raw.reportId ?? raw.reportNo ?? raw.report ?? ('rep-' + stamp(raw).slice(0, 16)),
    '检测报告代号');
  const protocol = parseProtocol(raw.protocol ?? raw.procedure ?? raw.standard ?? raw.spec);
  const signedAt = time(raw.signedAt ?? raw.signed ?? raw.signTime ?? raw.at);
  const inspector = named(raw.inspector ?? raw.inspectorId ?? raw.tester ?? raw.detector ?? raw.person ?? raw.reviewer,
    '检测人代号');
  const party = optionalPhrase(raw.party ?? raw.unit ?? raw.organization ?? raw.team, 70);
  const rawItems = raw.items ?? raw.checks ?? raw.results ?? raw.entries;
  ensure(Array.isArray(rawItems) && rawItems.length >= 1 && rawItems.length <= ITEM_CHECKS.length,
    'report_items', '分项报告条目数量超出约定范围');
  const items = [];
  const itemKeys = new Set();
  for (const row of rawItems) {
    const item = parseItem(row);
    ensure(!itemKeys.has(item.check), 'report_items', '同一份报告不能重复同一检验项');
    itemKeys.add(item.check);
    items.push(item);
  }
  const note = optionalPhrase(raw.note ?? raw.summary ?? raw.remark, 240) ?? '';
  let measurements = null;
  const rawMeasurements = raw.measurements ?? raw.metrics;
  if (rawMeasurements && typeof rawMeasurements === 'object') {
    measurements = {};
    if (Object.hasOwn(rawMeasurements, 'latency')) measurements.latency = int(rawMeasurements.latency, 1, 12000);
    if (Object.hasOwn(rawMeasurements, 'loss')) measurements.loss = int(rawMeasurements.loss, 0, 9999);
  }
  return { id, manifest, digest: manifestDigest, protocol, signedAt, inspector, party, items, note, measurements };
}

export function reportPerson(report) {
  return report.person || report.inspector || report.key;
}

export function reportCovers(report, item) {
  return report.items.some((row) => row.check === item && row.passed);
}

export function reportAvailableForCombo(state, report) {
  if (!report || report.withdrawal) return false;
  const key = state.keys?.[report.key];
  if (!key || key.withdrawal) return false;
  const grant = state.grants?.[report.grant];
  if (!grant || grant.withdrawal) return false;
  return true;
}

function independentPair(left, right) {
  return left.id !== right.id && left.key !== right.key && reportPerson(left) !== reportPerson(right);
}

function reportSummary(report) {
  return {
    id: report.id, key: report.key, person: reportPerson(report), party: report.party ?? null,
    grant: report.grant, protocol: report.protocol, signedAt: report.signedAt, received: report.received,
    items: report.items.map((row) => ({ check: row.check, passed: row.passed })),
  };
}

/**
 * Deterministically find a compliant combination of separately signed itemized
 * reports for one exact manifest. Coverage must include every required item and
 * every approved recusal pair must be witnessed by two independent sources
 * (distinct signing key and distinct natural inspector).
 */
export function evaluateCombination(state, release, now = 0, options = {}) {
  const ruleId = options.ruleId ?? null;
  const selection = options.selection ?? null;
  let rule;
  try {
    rule = resolveRule(state, release.family, ruleId);
  } catch (error) {
    if (error.code !== 'rule_missing' && error.code !== 'rule_unknown' && error.code !== 'rule_family') throw error;
    return { compliant: false, code: error.code, message: error.message, release: release.id, family: release.family,
      rule: ruleId, required: [], conflicts: [], missing: [], assignment: {}, chosen: [], reports: [], conflictChecks: [],
      fingerprint: null };
  }
  const requirement = rule.families[release.family];
  const required = requirement.items;
  const conflicts = requirement.conflicts;
  const all = release.reportIds.map((id) => state.reports?.[id]).filter(Boolean);
  let usable = all.filter((report) => reportAvailableForCombo(state, report));
  if (selection) {
    const chosenIds = new Set(selection);
    ensure(selection.length > 0 && selection.length <= 64, 'combination_selection', '指定组合的报告数量无效');
    for (const id of selection) ensure(release.reportIds.includes(id), 'combination_selection', '组合引用了不属于该清单的报告');
    usable = usable.filter((report) => chosenIds.has(report.id));
  }
  const byId = new Map(usable.map((report) => [report.id, report]));
  const coverers = new Map(required.map((item) => [
    item,
    usable.filter((report) => reportCovers(report, item))
      .sort((a, b) => a.received - b.received || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  ]));
  const missing = required.filter((item) => (coverers.get(item)?.length ?? 0) === 0);

  const conflictChecks = conflicts.map(([a, b]) => {
    const witnesses = [];
    for (const ra of coverers.get(a) ?? []) {
      for (const rb of coverers.get(b) ?? []) {
        if (independentPair(ra, rb)) witnesses.push({ a: ra.id, b: rb.id });
      }
    }
    return { pair: [a, b], satisfied: witnesses.length > 0, witnesses: witnesses.slice(0, 4) };
  });

  let assignment = null;
  if (missing.length === 0) {
    const assigned = {};
    const search = (index) => {
      if (index === required.length) return { ...assigned };
      const item = required[index];
      for (const report of coverers.get(item) ?? []) {
        let allowed = true;
        for (const [a, b] of conflicts) {
          if (a === item && assigned[b]) {
            const other = byId.get(assigned[b]);
            if (!other || !independentPair(report, other)) allowed = false;
          }
          if (b === item && assigned[a]) {
            const other = byId.get(assigned[a]);
            if (!other || !independentPair(report, other)) allowed = false;
          }
        }
        if (!allowed) continue;
        assigned[item] = report.id;
        const found = search(index + 1);
        if (found) return found;
        delete assigned[item];
      }
      return null;
    };
    assignment = search(0);
  }

  if (!assignment) {
    const code = missing.length ? 'coverage_missing' : 'recusal_conflict';
    return { compliant: false, code, release: release.id, family: release.family, rule: rule.id,
      ruleNote: rule.note ?? null, required, conflicts, missing,
      conflictChecks, assignment: {}, chosen: [], reports: [], fingerprint: null };
  }

  const chosenIds = [...new Set(Object.values(assignment))].sort();
  const chosenReports = chosenIds.map((id) => byId.get(id)).filter(Boolean);
  const descriptor = {
    release: release.id, rule: rule.id, family: release.family, required, conflicts,
    assignment, chosen: chosenIds,
    content: chosenReports.map((report) => ({ id: report.id, body: stamp(report.envelope?.body ?? report.body) })),
  };
  return {
    compliant: true, code: null, release: release.id, family: release.family, rule: rule.id,
    ruleNote: rule.note ?? null, required, conflicts, missing: [], conflictChecks,
    assignment, chosen: chosenIds, reports: chosenReports.map(reportSummary),
    persons: [...new Set(chosenReports.map(reportPerson))].sort(),
    sources: [...new Set(chosenReports.map((report) => report.key))].sort(),
    fingerprint: stamp(descriptor),
  };
}

export function requireCompliant(state, release, now, options = {}) {
  const result = evaluateCombination(state, release, now, options);
  ensure(result.compliant, result.code ?? 'combination_invalid', combinationMessage(result));
  return result;
}

function combinationMessage(result) {
  if (result.code === 'coverage_missing') return '现有分项报告未能覆盖规则要求的全部检验项';
  if (result.code === 'recusal_conflict') return '组合未满足检验规则的回避关系，同一检测来源承担了相互制约的判断';
  if (result.code === 'rule_missing') return '该配置族尚无已核准的检验规则';
  return '检验报告组合不满足已核准的检验规则';
}

/** Mark the active certification of a release invalid when it relies on any of
 *  the given report ids. Returns the invalidated certification id or null. */
export function invalidateCurrentCert(state, release, reportIds, actor, at, reason, code = 'report-withdrawn') {
  const certId = release.certification;
  if (!certId) return null;
  const cert = (release.certifications ?? []).find((row) => row.id === certId);
  if (!cert || cert.status !== 'active' || !cert.reports.some((id) => reportIds.includes(id))) return null;
  cert.status = 'invalidated';
  cert.invalidated = { actor, at, reason, code };
  release.certification = null;
  return cert.id;
}

/** Unconditionally invalidate the current certification (e.g. the supplier
 *  signing credential behind the exact manifest was withdrawn). */
export function invalidateActiveCert(state, release, actor, at, reason, code = 'basis-withdrawn') {
  const certId = release.certification;
  if (!certId) return null;
  const cert = (release.certifications ?? []).find((row) => row.id === certId);
  if (!cert || cert.status !== 'active') return null;
  cert.status = 'invalidated';
  cert.invalidated = { actor, at, reason, code };
  release.certification = null;
  return cert.id;
}
