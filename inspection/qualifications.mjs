import { ensure, fields, list, named, phrase, time } from '../protocol/value.mjs';
import { keyOf } from '../trust/keys.mjs';
import { permit } from '../trust/scope.mjs';
import { ITEM_CHECKS, maxRuleFamilies, normalizeItems, parseRuleFamily } from './engine.mjs';

const maxGrantDays = 180 * 86400000;
const maxGrantFamilies = 20;
const maxGrantItems = ITEM_CHECKS.length;

export function ruleOf(state, id) {
  return state.rules?.[named(id, '检验规则')] ?? (() => {
    ensure(false, 'rule_unknown', '已核准的检验规则不存在');
  })();
}

export function grantOf(state, id) {
  const grant = state.grants?.[named(id, '检验核准')];
  ensure(grant, 'grant_unknown', '检验方核准记录不存在');
  return grant;
}

/** Administrator approves the inspection rulebook: required items and the
 *  recusal (avoidance) pairs for every applicable configuration family. */
export function registerRule(state, actor, raw, ctx) {
  fields(raw, ['kind', 'families', 'note']);
  permit(state, actor, 'admin');
  const knownFamilies = new Set(Object.keys(state.roster.families));
  const families = list(raw.families, 1, maxRuleFamilies,
    (row) => parseRuleFamily(row, knownFamilies), (row) => row.family);
  const record = {
    id: ctx.request,
    families: Object.fromEntries(families.map((row) => [row.family, row])),
    note: phrase(raw.note, 240),
    actor,
    at: ctx.now,
  };
  state.rules[record.id] = record;
  return { id: record.id, families: Object.keys(record.families).sort(), items: normalizeItems(
    families.flatMap((row) => row.items)) };
}

/** Administrator grants an independent inspection signing party the exact
 *  items it may sign, the configuration families in scope and a validity window. */
export function grantInspection(state, actor, raw, ctx) {
  fields(raw, ['kind', 'key', 'party', 'items', 'families', 'starts', 'ends', 'note'], ['person']);
  permit(state, actor, 'admin');
  const key = keyOf(state, named(raw.key, '签名资格'));
  ensure(key.purpose === 'inspector', 'key_scope', '检验核准只能授予独立检验签名资格');
  const items = normalizeItems(raw.items.map((row) => {
    ensure(ITEM_CHECKS.includes(row), 'grant_items', '核准检验项不在目录内');
    return row;
  }));
  ensure(items.length >= 1 && items.length <= maxGrantItems, 'grant_items', '核准检验项数量无效');
  const families = list(raw.families, 1, maxGrantFamilies,
    (row) => {
      const id = named(row, '台架族');
      ensure(state.roster.families[id], 'family_unknown', '核准范围引用了未知台架族');
      return id;
    }, (row) => row);
  const starts = time(raw.starts);
  const ends = time(raw.ends);
  ensure(starts >= ctx.now && starts < ends && ends - starts <= maxGrantDays,
    'grant_window', '核准有效窗口无效');
  const person = raw.person === undefined || raw.person === null ? null : named(raw.person, '检测人代号');
  const party = phrase(raw.party, 70);
  const record = {
    id: ctx.request, key: key.id, fingerprint: key.fingerprint, person, party,
    items, families, starts, ends, note: phrase(raw.note, 240), actor, at: ctx.now, withdrawal: null,
  };
  state.grants[record.id] = record;
  return { id: record.id, key: record.key, person, party, items, families, starts, ends };
}

export function markGrantWithdrawn(state, grant, actor, at, reason) {
  ensure(!grant.withdrawal, 'grant_withdrawn', '该检验核准已经撤回');
  grant.withdrawal = { actor, at, reason };
  return grant;
}
