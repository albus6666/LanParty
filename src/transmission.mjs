export const TRANSMISSION_STATES = ['off', 'muted', 'deafened', 'closed', 'transition', 'open', 'sending', 'connecting', 'unknown', 'received'];
const gateStates = ['open', 'closed', 'transition'];

// Read the current AudioParam values, rather than the room coordinator's target.
export function localTransmission({ active, muted, deafened, connected, gain = 1, roomGain = 1, closing = false, zeroVolume = false }) {
  if (!active) return 'off';
  if (deafened) return 'deafened';
  if (muted) return 'muted';
  if (gain === 0 || roomGain === 0) return 'closed';
  if (closing || roomGain < 1 || zeroVolume) return 'transition';
  return connected ? 'open' : 'connecting';
}

export function acceptTransmission(frame, previous, now) {
  if (!frame || frame.v !== 1 || typeof frame.epoch !== 'string' || frame.epoch.length > 64 ||
      !Number.isSafeInteger(frame.seq) || frame.seq < 0 || !gateStates.includes(frame.state)) return previous;
  if (previous?.epoch === frame.epoch && previous.seq >= frame.seq) return previous;
  return { epoch: frame.epoch, seq: frame.seq, state: frame.state, received: now };
}

export function remoteTransmission(person, frame, connected, now) {
  if (!person.connected) return 'connecting';
  if (!person.active) return 'off';
  if (person.deafened) return 'deafened';
  if (person.muted) return 'muted';
  if (!connected) return 'connecting';
  return frame && now - frame.received < 1200 ? frame.state : 'unknown';
}

const labels = {
  off: ['Голос выключен', 'ВЫКЛЮЧЕН', 'ВЫКЛ'],
  muted: ['Микрофон отключён · звук не передаётся', 'ОТКЛЮЧЁН · 0%', '0%'],
  deafened: ['Звук отключён · микрофон не передаёт звук', 'ЗВУК ВЫКЛ · 0%', '0%'],
  closed: ['Микрофон полностью приглушён · звук не передаётся', 'ПРИГЛУШЁН · 0%', '0%'],
  transition: ['Переключение микрофонов · звук ещё может передаваться', 'ПЕРЕХОД', 'ПЕРЕХОД'],
  open: ['Микрофон открыт · тишина', 'ОТКРЫТ · ТИШИНА', 'ТИШИНА'],
  sending: ['Передаёт звук собеседникам', 'ПЕРЕДАЁТ', 'ЭФИР'],
  connecting: ['Нет голосового соединения', 'НЕТ СВЯЗИ', 'НЕТ СВЯЗИ'],
  unknown: ['Нет сигнала · состояние микрофона неизвестно (старая версия или нет данных)', 'НЕТ СИГНАЛА', 'НЕТ СИГНАЛА'],
  received: ['Получен звук · состояние микрофона неизвестно', 'ПОЛУЧЕН ЗВУК', 'ЗВУК']
};
export function transmissionView(state, level = 0, voice = {}) {
  if (!TRANSMISSION_STATES.includes(state)) state = 'unknown';
  const audible = !!voice.speaking;
  if (state === 'open' && audible) state = 'sending';
  if (state === 'unknown' && audible) state = 'received';
  const speaking = state === 'sending' || state === 'received';
  const [label, badge, compact] = labels[state];
  return { state, label, badge, compact, speaking, loud: speaking && !!voice.loud,
    level: ['sending', 'received', 'transition', 'open', 'unknown'].includes(state) ? level : 0 };
}
