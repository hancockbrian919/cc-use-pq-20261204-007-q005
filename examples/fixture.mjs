import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signatureBytes } from '../protocol/signature.mjs';
import { checksum, stamp } from '../protocol/value.mjs';

export function at(seconds) {
  return new Date(Date.UTC(2026, 11, 4, 4, 0, seconds)).toISOString();
}

export function roster() {
  return {
    site: '合成通信台架',
    families: [{ id: 'link-bench', title: '合成通信族', latency: 25, loss: 10, sampleTimeout: 120, stationLimit: 14 }],
    pools: [
      { id: 'east', title: '东台区', family: 'link-bench', trialLimit: 2 },
      { id: 'west', title: '西台区', family: 'link-bench', trialLimit: 2 },
    ],
    people: [
      { id: 'admin', roles: ['admin'], pools: [] },
      { id: 'audit', roles: ['auditor'], pools: [] },
      { id: 'planner', roles: ['maintainer'], pools: ['east', 'west'] },
      { id: 'controller', roles: ['controller'], pools: ['east', 'west'] },
      { id: 'operator', roles: ['operator'], pools: ['east'] },
      { id: 'remote', roles: ['operator'], pools: ['west'] },
      { id: 'dual', roles: ['operator', 'controller', 'maintainer'], pools: ['east'] },
    ],
  };
}

export const keyReceipt = (purpose, key, ends = 3600) => ({
  kind: 'register-key', purpose, family: 'link-bench', publicKey: key.publicKey, starts: at(1),
  ends: at(ends), note: '合成签名方',
});

export function keyPair(id) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { id, publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), privateKey };
}

export function evidence(key, purpose, body) {
  return { key: key.id, body, signature: sign(null, signatureBytes(purpose, body), key.privateKey).toString('base64') };
}

export function packageDocuments(id, version, supplier, inspector, options = {}) {
  const buffers = Object.entries({ 'routing.cfg': '合成配置 ' + id, 'test/markers.cfg': '场景占位 ' + version })
    .map(([path, text]) => [path, Buffer.from(text)]);
  const files = buffers.map(([path, buffer]) => ({
    path, bytes: buffer.length, sha256: checksum(buffer),
  }));
  const manifest = { id, family: 'link-bench', version, creator: '合成试制组', signedAt: at(5), files, ...options.manifest };
  const report = { release: id, manifest: stamp(manifest), signedAt: at(6), baseline: stamp({ local: 'reference' }),
    measurements: { latency: 19, loss: 2 }, checks: ['isolation', 'format', 'startup'].map((check) => ({ check, passed: true })),
    note: '合成材料的独立检测', ...options.report };
  return { action: { kind: 'accept-release', artifact: evidence(supplier, 'supplier', manifest),
    inspection: evidence(inspector, 'inspector', report) },
  files: buffers.map(([path, buffer]) => ({ path, content: buffer.toString('base64') })), manifest };
}

export function plan(release, options = {}) {
  return { kind: 'submit-plan', pool: 'east', release, stations: ['bench-a', 'bench-b', 'bench-c'],
    pilots: ['bench-a'], minimum: 1, concurrent: 1, starts: at(20), ends: at(300),
    note: '分批启用合成配置', ...options };
}

export function observation(key, trial, release, channel, seconds, evidenceBody) {
  const body = { trial: trial.trial, station: trial.station, release, nonce: trial.nonce, channel,
    observed: at(seconds), evidence: evidenceBody };
  return { kind: 'observe', receipt: evidence(key, 'station', body) };
}

export function directory(work) {
  const path = mkdtempSync(join(tmpdir(), 'bench-custody-'));
  try { return work(path); } finally { rmSync(path, { force: true, recursive: true }); }
}

// --- 分项检验报告（多单位、多资质、回避组合）辅助材料 ---

export const itemChecks = ['isolation', 'format', 'startup'];

export function defaultBundle(id, version, options = {}) {
  const buffers = Object.entries({ 'routing.cfg': '合成配置 ' + id, 'test/markers.cfg': '场景占位 ' + version })
    .map(([path, text]) => [path, Buffer.from(text)]);
  const files = buffers.map(([path, buffer]) => ({ path, bytes: buffer.length, sha256: checksum(buffer) }));
  const manifest = { id, family: 'link-bench', version, creator: '合成试制组', signedAt: at(5), files, ...options.manifest };
  return { manifest, files: buffers.map(([path, buffer]) => ({ path, content: buffer.toString('base64') })), meta: files };
}

export function manifestRegistration(id, version, supplier, options = {}) {
  const bundle = defaultBundle(id, version, options);
  const digest = stamp(bundle.manifest);
  return { action: { kind: 'register-manifest', artifact: evidence(supplier, 'supplier', bundle.manifest) },
    manifest: bundle.manifest, files: bundle.files, digest };
}

export function ruleMaterial(families, note = '已核准的分项检验规则') {
  return { kind: 'register-rule', families, note };
}

export const linkRule = (overrides = {}) => ruleMaterial([
  { family: 'link-bench', items: ['isolation', 'format', 'startup'],
    conflicts: [['isolation', 'startup'], ['format', 'startup']], ...overrides },
]);

export function grantMaterial(key, options = {}) {
  return {
    kind: 'grant-inspection', key: key.id,
    party: options.party ?? key.id,
    person: options.person === undefined ? null : options.person,
    items: options.items ?? ['isolation', 'format', 'startup'],
    families: options.families ?? ['link-bench'],
    starts: options.starts ?? at(7), ends: options.ends ?? at(3600),
    note: options.note ?? '管理员核准检验项、适用范围与有效窗口',
  };
}

export function itemReportBody(options) {
  const { id, manifest, digest, items, signedAt = at(9), inspector = 'detective-one',
    protocol = { id: 'proc-synth-inspect', version: 1 }, note = '合成分项检测的实际记录', party } = options;
  return { id, manifest, digest, protocol, signedAt, inspector, items, note, ...(party ? { party } : {}) };
}

export function itemResult(check, passed = true, extra = {}) {
  const content = {
    isolation: { detail: '配置归属与隔离通道核验一致，未发现串族', metrics: { latency: 19, loss: 2 } },
    format: { detail: '清单条目、字节数与摘要逐项核对通过', record: checksum(Buffer.from('format-record-' + check)) },
    startup: { detail: '台架试启质量达标，时延与丢失率在阈值内', metrics: { latency: 21, loss: 1 } },
  }[check] ?? { detail: '分项检测记录' };
  return { check, passed, ...content, ...extra };
}

export function reportSubmission(key, body) {
  return { kind: 'submit-report', report: evidence(key, 'inspector', body) };
}

export function certifyMaterial(release, fingerprint, note = '独立人员按核准规则签发', extra = {}) {
  return { kind: 'certify-release', release, fingerprint, note, ...extra };
}
