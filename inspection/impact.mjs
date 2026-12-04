import { quarantineKey, quarantineRelease } from '../maintenance/incidents.mjs';
import { withdrawGrant, withdrawReport } from './reports.mjs';
import { ensure, fields, named, option, own, page } from '../protocol/value.mjs';
import { permit } from '../trust/scope.mjs';

export function previewImpact(state, actor, raw, at) {
  fields(raw, ['target', 'id'], ['limit', 'after']);
  permit(state, actor, 'admin');
  const kind = option(raw.target, ['release', 'key', 'report', 'grant']);
  const id = named(raw.id);
  const future = structuredClone(state);
  const ctx = { now: at, request: 'preview' };
  const reason = '计划中的隔离、撤信或撤回检测资料';
  let impact;
  let releaseIds;
  if (kind === 'release') {
    impact = quarantineRelease(future, actor, { kind: 'quarantine-release', release: id, reason }, ctx);
    releaseIds = [id];
  } else if (kind === 'key') {
    impact = quarantineKey(future, actor, { kind: 'withdraw-key', key: id, reason }, ctx);
    releaseIds = impact.releases ?? [id];
  } else if (kind === 'report') {
    impact = withdrawReport(future, actor, { kind: 'withdraw-report', report: id, reason }, ctx);
    releaseIds = impact.releases ?? (impact.release ? [impact.release] : [id]);
  } else {
    impact = withdrawGrant(future, actor, { kind: 'withdraw-grant', grant: id, reason }, ctx);
    releaseIds = impact.releases ?? [id];
  }
  const rows = impact.stations.map(({ id: stationId, changes }) => {
    const before = own(state.stations, stationId);
    const after = own(future.stations, stationId);
    ensure(before && after, 'preview_station', '无法核算台架影响');
    return {
      id: stationId, currentBoot: before.boot, resultingBoot: after.boot,
      currentWork: before.reservation?.plan ?? null, remainingWork: after.reservation?.plan ?? null,
      operations: changes.map((change) => change.status), floor: after.floor,
    };
  });
  return {
    kind, id, work: impact.work, releases: releaseIds,
    alternative: impact.alternative ?? null,
    alternatives: impact.alternatives ?? null,
    totals: {
      staged: rows.filter((row) => row.operations.includes('cancelled')).length,
      reverted: rows.filter((row) => row.operations.includes('rolled-back')).length,
      blocked: rows.filter((row) => row.operations.includes('blocked')).length,
    },
    ...page(rows, raw),
  };
}
