import { voiceActivity, resolvedTheme } from './ui-state.mjs';
import { drawMonogram } from './overlay-monogram.mjs';
import { transmissionView } from './transmission.mjs';
const api = window.overlay;
const $ = id => document.getElementById(id);
const rows = new Map();
const activity = new Map();
function configure(config) {
  document.body.dataset.theme = resolvedTheme(config.theme, config.darkPreferred);
  document.body.classList.toggle('locked', config.locked);
  $('lock').setAttribute('aria-pressed', String(config.locked));
  $('interaction-mode').textContent = 'Ctrl+Shift+L · вернуться в игру';
}
const icons = {
  muted: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 5V4a2 2 0 0 1 4 0v4M3 7v1a5 5 0 0 0 8 4M5 7v1a3 3 0 0 0 4 3M8 13v2M5 15h6M2 2l12 12"/></svg>',
  deafened: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 9V7a6 6 0 0 1 12 0v2M2 8h3v6H2zM11 8h3v6h-3M1 1l14 14"/></svg>',
  inactive: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10"/></svg>',
  connecting: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5"/><path d="M8 5v3l2 1"/></svg>'
};
function createRow(person) {
  const row = document.createElement('div'); row.className = 'person'; row.dataset.peer = person.id;
  row.setAttribute('role', 'listitem');
  const avatar = document.createElement('div'); avatar.className = 'avatar';
  const info = document.createElement('div'); info.className = 'info';
  const wave = document.createElement('div'); wave.className = 'voice-wave'; wave.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 32; i++) {
    const bar = document.createElement('i');
    bar.style.setProperty('--bar-height', `${13 + Math.sin(i * .62) ** 2 * 13}px`);
    wave.append(bar);
  }
  const nameWrap = document.createElement('div'); nameWrap.className = 'name-wrap'; nameWrap.append(wave);
  const name = document.createElement('div'); name.className = 'name';
  const status = document.createElement('div'); status.className = 'status';
  const badge = document.createElement('span'); badge.className = 'tx-label';
  nameWrap.append(name); info.append(nameWrap, status, badge);
  row.append(avatar, info); row.refs = { avatar, name, status, badge }; return row;
}
function update(data) {
  configure(data.config);
  const ids = new Set(data.people.map(person => person.id));
  for (const [id, row] of rows) if (!ids.has(id)) { row.remove(); rows.delete(id); activity.delete(id); }
  for (const person of data.people) {
    let row = rows.get(person.id);
    if (!row) { row = createRow(person); rows.set(person.id, row); $('overlay-people').append(row); }
    const transmission = !person.connected ? 'connecting' : !person.active ? 'off' : person.deafened ? 'deafened' : person.muted ? 'muted' : person.transmission || 'unknown';
    const enabled = ['open', 'unknown'].includes(transmission);
    const voice = voiceActivity(enabled ? person.level || 0 : 0, enabled ? activity.get(person.id) : {}, performance.now());
    activity.set(person.id, voice);
    const state = transmissionView(transmission, person.level || 0, voice);
    const { avatar, name, status, badge } = row.refs;
    row.dataset.transmission = state.state;
    badge.textContent = state.compact;
    if (row.displayName !== person.name) {
      avatar.replaceChildren(drawMonogram(person.name));
      name.textContent = person.name;
      row.displayName = person.name;
    }
    const targetAmplitude = state.speaking ? Math.min(1, Math.sqrt(state.level) * 2) : 0;
    // Fast attack follows syllables; a short release prevents a harsh cutoff.
    const previousAmplitude = row.waveAmplitude || 0;
    row.waveAmplitude = !state.speaking ? 0 : targetAmplitude >= previousAmplitude ? targetAmplitude : previousAmplitude * .2 + targetAmplitude * .8;
    row.style.setProperty('--voice-amplitude', String(row.waveAmplitude));
    row.classList.toggle('speaking', state.speaking); row.classList.toggle('loud', state.loud);
    row.classList.toggle('muted', person.muted || person.deafened);
    row.classList.toggle('inactive', !person.active);
    const label = state.label;
    const icon = !person.connected ? 'connecting' : person.deafened ? 'deafened' : person.muted || state.state === 'closed' ? 'muted' : !person.active ? 'inactive' : '';
    if (status.dataset.icon !== icon) { status.innerHTML = icons[icon] || ''; status.dataset.icon = icon; }
    status.hidden = !icon;
    status.setAttribute('aria-label', label);
    row.title = `${person.name}${person.self ? ' (вы)' : ''} · ${label}`;
    row.setAttribute('aria-label', row.title);
  }
  $('online-count').textContent = String(data.people.length);
  $('overlay-empty').hidden = data.people.length > 1;
}
$('lock').addEventListener('click', () => api.command('toggle-lock'));
$('hide').addEventListener('click', () => api.command('hide'));
api.on('overlay-data', update); api.on('overlay-config', configure);
api.init().then(update).catch(console.error);
