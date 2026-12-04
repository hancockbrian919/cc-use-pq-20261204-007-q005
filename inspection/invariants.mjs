import { releaseAvailable } from '../catalog/releases.mjs';
import { authenticate } from '../protocol/signature.mjs';
import { own, stamp } from '../protocol/value.mjs';
import { availableSlot } from '../stations/slots.mjs';
import { permit } from '../trust/scope.mjs';
import { ITEM_CHECKS, evaluateCombination } from './engine.mjs';
import { floorHistory } from './custody.mjs';

function stationIssues(state, station, expectedFloor, issue) {
  if (station.floor !== expectedFloor) issue('floor_history');
  const key = own(state.keys, station.key);
  if (key?.purpose !== 'station' || key.family !== station.family) issue('station_key');
  if (Boolean(station.boot) === Boolean(station.blocked)) issue('boot_block');
  if (station.isolation) {
    const isolation = own(state.isolations, station.isolation);
    if (!isolation || isolation.station !== station.id || isolation.cleared || station.reservation || station.trial) {
      issue('station_isolation');
    }
  }
  const entries = Object.entries(station.slots);
  for (const [position, slot] of entries) {
    if (!slot) continue;
    const release = slot.release === null ? null : own(state.releases, slot.release);
    if (slot.release === null ? slot.version !== 0 || slot.manifest !== null :
      !release || release.version !== slot.version || release.digest !== slot.manifest || release.family !== station.family) {
      issue('slot_release');
    }
    if (slot.confirmedAt !== null && (slot.version > station.floor || slot.confirmedAt < slot.installedAt)) {
      issue('slot_floor');
    }
    if (slot.confirmedAt === null && position !== station.reservation?.slot) issue('slot_reservation');
    if (slot.confirmedAt !== null && release) {
      const record = own(state.plans, slot.confirmation?.plan)?.progress[station.id];
      if (!record || record.confirmed !== slot.confirmedAt || record.proof !== slot.confirmation.proof) {
        issue('slot_custody');
      }
    }
  }
  const boot = station.boot && station.slots[station.boot];
  if (station.reservation) {
    const plan = own(state.plans, station.reservation.plan);
    const progress = plan?.progress[station.id];
    const candidate = station.slots[station.reservation.slot];
    if (station.blocked || !candidate || candidate.confirmedAt !== null || candidate.release !== plan?.release ||
      progress?.stage !== station.reservation.stage ||
      progress?.status !== (station.trial ? 'trial' : 'staged')) issue('reservation');
  } else if (station.trial) {
    issue('reservation');
  }
  if (station.trial) {
    const trial = station.trial;
    if (station.boot !== trial.slot || station.reservation?.plan !== trial.plan ||
      !availableSlot(state, station.slots[trial.previous]) || trial.deadline <= trial.activated) issue('trial');
  } else if (station.boot && !availableSlot(state, boot)) {
    issue('untrusted_active');
  }
}

function planIssues(state, plan, issue) {
  const { pool, release, manifest, cohort, pilots, minimum, concurrent, starts, ends } = plan;
  if (stamp({ pool, release, manifest, cohort, pilots, minimum, concurrent, starts, ends }) !== plan.fingerprint) {
    issue('plan_fingerprint');
  }
  const entry = own(state.releases, plan.release);
  if (!entry || entry.digest !== manifest) issue('plan_manifest');
  if (!plan.freeze && !releaseAvailable(state, entry)) issue('plan_freeze');
  for (const [id, work] of Object.entries(plan.progress)) {
    const station = own(state.stations, id);
    if (!station || !cohort.includes(id) || station.pool !== plan.pool) {
      issue('plan_membership');
      continue;
    }
    if (['staged', 'trial'].includes(work.status) && station.reservation?.plan !== plan.id) issue('plan_reservation');
    if (work.status === 'confirmed' && (station.floor < entry?.version || stamp(work.samples) !== work.proof)) {
      issue('plan_confirmation');
    }
  }
}

function inspectionIssues(state, issue) {
  for (const rule of Object.values(state.rules ?? {})) {
    for (const [family, req] of Object.entries(rule.families ?? {})) {
      if (!state.roster.families[family] || !Array.isArray(req.items) ||
        req.items.some((item) => !ITEM_CHECKS.includes(item)) || req.items.length === 0 ||
        !Array.isArray(req.conflicts) || req.conflicts.some((pair) =>
          !Array.isArray(pair) || pair.length !== 2 || pair.some((item) => !req.items.includes(item)) || pair[0] === pair[1])) {
        issue(rule.id)('inspection_rule');
      }
    }
  }
  for (const grant of Object.values(state.grants ?? {})) {
    const key = own(state.keys, grant.key);
    if (!key || key.purpose !== 'inspector' || !Array.isArray(grant.items) ||
      grant.items.some((item) => !ITEM_CHECKS.includes(item)) || !Array.isArray(grant.families) ||
      grant.families.some((family) => !state.roster.families[family]) ||
      !(grant.starts < grant.ends)) {
      issue(grant.id)('inspection_grant');
    }
  }
  for (const report of Object.values(state.reports ?? {})) {
    const release = own(state.releases, report.release);
    const key = own(state.keys, report.key);
    const grant = own(state.grants, report.grant);
    if (!release || !key || key.purpose !== 'inspector' || !grant || grant.key !== report.key ||
      release.digest !== report.digest) {
      issue(report.id)('report_binding');
      continue;
    }
    try {
      authenticate(report.envelope, key.publicKey, 'inspector');
    } catch {
      issue(report.id)('report_signature');
    }
    if (report.withdrawal && (!report.withdrawal.at || !report.withdrawal.actor)) issue(report.id)('report_withdrawal');
  }
  for (const release of Object.values(state.releases)) {
    if (release.mode !== 'itemized') continue;
    for (const id of release.reportIds ?? []) {
      const report = own(state.reports, id);
      if (!report || report.release !== release.id) issue(release.id)('dossier_membership');
    }
    const certs = release.certifications ?? [];
    for (const cert of certs) {
      for (const id of cert.reports ?? []) {
        const report = own(state.reports, id);
        if (!report || report.release !== release.id) issue(cert.id)('certification_membership');
      }
      if (cert.status === 'active') {
        if (release.certification !== cert.id) issue(cert.id)('certification_pointer');
        const result = evaluateCombination(state, release, cert.at ?? state.now,
          { ruleId: cert.rule, selection: cert.selection ?? null });
        if (!result.compliant || result.fingerprint !== cert.fingerprint) issue(cert.id)('certification_basis');
      } else if (cert.status === 'invalidated' && release.certification === cert.id) {
        issue(cert.id)('certification_pointer');
      }
    }
    if (release.certification && !certs.some((cert) => cert.id === release.certification && cert.status === 'active')) {
      issue(release.id)('certification_pointer');
    }
    if (!release.quarantine && release.certification && !releaseAvailable(state, release)) {
      issue(release.id)('certification_unavailable');
    }
  }
}

export function inspectState(state, actor) {
  permit(state, actor, 'auditor');
  const issues = [];
  const collect = (id) => (code) => issues.push({ id, code });
  const highest = floorHistory(state);
  for (const station of Object.values(state.stations)) {
    stationIssues(state, station, highest.get(station.id) ?? 0, collect(station.id));
  }
  for (const plan of Object.values(state.plans)) planIssues(state, plan, collect(plan.id));
  inspectionIssues(state, collect);
  for (const isolation of Object.values(state.isolations)) {
    const station = own(state.stations, isolation.station);
    const current = station?.isolation === isolation.id;
    if (!station || current === Boolean(isolation.cleared) ||
      (isolation.cleared && state.clearanceProofs[isolation.cleared.proof] !== isolation.id)) {
      collect(isolation.id)('clearance');
    }
  }
  return { status: issues.length ? 'inconsistent' : 'consistent', issues,
    stations: Object.keys(state.stations).length, plans: Object.keys(state.plans).length };
}
