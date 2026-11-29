import { AUDIO_PROFILES, normalizeQuality, normalizeBuffer, audioDescription, setReceiverBuffer } from './audio-quality.mjs';
import { friendVolume, microphoneGain, playbackGain, voiceActivity, resolvedTheme } from './ui-state.mjs';
import { createGainStream, setGain } from './audio-mix.mjs';
import { RoomMicGate } from './room-mic.mjs';
import { createOutgoingNormalizer } from './voice-processing.mjs';
import { localTransmission, remoteTransmission, acceptTransmission, transmissionView } from './transmission.mjs';

const api = window.lanparty;
const $ = id => document.getElementById(id);
let settings;
let network;
let peers = [];
let stream;
let captureStream;
let micMix;
let audioContext;
let micAnalyser;
let joining = false;
let running = false;
let toastTimer;
let meterTick = 0;
const connections = new Map();
const queues = new Map();
const peerNodes = new Map();
const activity = new Map();
const transmissions = new Map();
const transmissionEpoch = crypto.randomUUID();
let transmissionSeq = 0;
let lastTransmission = 0;
let lastTransmissionState = '';
let localView;
let lastOverlayUpdate = 0;
let roomGate;
let roomState = { gain: 1, status: 'off' };
const darkPreference = window.matchMedia('(prefers-color-scheme: dark)');
const icon = name => { const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); const use = document.createElementNS(svg.namespaceURI, 'use'); use.setAttribute('href', `#i-${name}`); svg.append(use); return svg; };

function toast(message) {
  $('toast').textContent = message; $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3200);
}
function notice(message = '') { $('notice').textContent = message; $('notice').hidden = !message; }
function showError(error, fallback) {
  const messages = { NotAllowedError: 'Разрешите доступ к микрофону в настройках конфиденциальности системы, затем включите голос ещё раз.', NotFoundError: 'Микрофон не найден. Подключите его и выберите в списке слева.', NotReadableError: 'Не удалось открыть микрофон. Проверьте, не занят ли он другой программой.', OverconstrainedError: 'Выбранный микрофон недоступен. Выберите другое устройство.' };
  notice(messages[error.name] || `${fallback}: ${error.message || error}`);
  console.error(fallback, error);
}
async function save(patch) { settings = await api.save(patch); }
function updateNetwork(value) {
  network = value;
  $('network-status').textContent = value.error ? 'Ошибка сети' : 'Поиск участников работает';
  $('local-address').textContent = value.addresses.join(' · ') || 'Нет сетевого адаптера';
  $('diagnostic-text').textContent = `Ваши адреса: ${value.addresses.join(', ') || 'не найдены'}\nОбнаружение: UDP ${value.discoveryPort}. Связь: TCP ${value.port || 'недоступен'}. Звук: динамические UDP-порты WebRTC.\n${value.error ? `Ошибка: ${value.error}` : 'Автопоиск работает. Голос передаётся напрямую между участниками.'}`;
  if (value.error) notice(`Ошибка сети: ${value.error}. Проверьте брандмауэр и перезапустите приложение.`);
}
function initials(name) { return [...name.trim()].slice(0, 2).join('').toUpperCase(); }
function makeParticipant(person, self = false) {
  let row = peerNodes.get(person.id);
  if (!row) {
    row = document.createElement('div'); row.className = `participant${self ? ' self' : ''}`; row.dataset.peer = person.id;
    const avatar = document.createElement('div'); avatar.className = 'avatar';
    const info = document.createElement('div'); info.className = 'participant-info';
    const name = document.createElement('div'); name.className = 'participant-name';
    const status = document.createElement('div'); status.className = 'participant-status'; info.append(name, status);
    const right = document.createElement('div'); right.className = 'participant-right';
    const badge = document.createElement('span'); badge.className = 'speaking-badge transmission-badge'; right.append(badge);
    const ping = document.createElement('span'); ping.className = 'ping'; right.append(ping);
    let slider, output;
    if (!self) {
      const mix = document.createElement('div'); mix.className = 'friend-mix';
      slider = document.createElement('input'); slider.type = 'range'; slider.min = '0'; slider.max = '200'; slider.dataset.friendVolume = person.id;
      slider.setAttribute('aria-label', `Громкость: ${person.name}`);
      output = document.createElement('output');
      slider.addEventListener('input', () => { const value = Number(slider.value); settings.friendVolumes[person.id] = value; output.textContent = `${value}%`; applyPlayback(); });
      slider.addEventListener('change', () => save({ friendVolume: { id: person.id, volume: Number(slider.value) } }).catch(error => showError(error, 'Не удалось сохранить громкость')));
      mix.append(slider, output); right.append(mix);
    } else { const label = document.createElement('span'); label.className = 'self-label'; label.textContent = 'Ваш микрофон'; right.append(label); }
    row.append(avatar, info, right); row.refs = { avatar, name, status, badge, ping, slider, output }; peerNodes.set(person.id, row);
  }
  const { avatar, name, status, ping, slider, output } = row.refs;
  avatar.textContent = initials(person.name); name.textContent = person.name;
  if (self) { const you = document.createElement('span'); you.className = 'you'; you.textContent = 'Вы'; name.append(you); }
  const connection = connections.get(person.id);
  status.dataset.rest = self ? (stream ? settings.deafened ? 'Звук и микрофон отключены' : settings.muted ? 'Микрофон отключён' : 'Микрофон включён' : 'Голос выключен') : !person.connected ? 'Подключение…' : !person.active ? 'В сети · голос выключен' : !stream ? 'Готов к разговору' : connection?.pc.connectionState === 'connected' ? person.deafened ? 'Звук отключён' : person.muted ? 'Микрофон отключён' : 'Голос подключён' : 'Подключение голоса…';
  const canSpeak = self ? !!stream && !settings.muted && !settings.deafened : person.active && person.connected && !person.muted && !person.deafened && connection?.pc.connectionState === 'connected';
  if (!canSpeak) { activity.delete(person.id); row.classList.remove('speaking', 'loud'); }
  const voice = canSpeak ? activity.get(person.id) : null;
  status.textContent = row.transmissionView?.label || status.dataset.rest;
  ping.textContent = !self && connection?.latency != null ? `${connection.latency} мс` : '';
  ping.title = 'Пинг по сети туда и обратно, без задержки аудиооборудования';
  if (slider) { slider.setAttribute('aria-label', `Громкость: ${person.name}`); if (document.activeElement !== slider) slider.value = friendVolume(settings, person.id); output.textContent = `${friendVolume(settings, person.id)}%`; }
  return row;
}
function render() {
  if (!settings) return;
  const people = [{ id: settings.id, name: settings.name, self: true }, ...peers];
  const ids = new Set(people.map(person => person.id));
  for (const [id, row] of peerNodes) if (!ids.has(id)) { row.remove(); peerNodes.delete(id); activity.delete(id); }
  people.forEach((person, index) => { const row = makeParticipant(person, person.self); if ($('participants').children[index] !== row) $('participants').insertBefore(row, $('participants').children[index] || null); });
  $('people-count').textContent = String(peers.length + 1);
  $('empty-state').hidden = peers.length > 0;
  $('mute').setAttribute('aria-pressed', String(settings.muted));
  $('mute').setAttribute('aria-label', settings.muted ? 'Включить микрофон' : 'Отключить микрофон');
  $('mute').replaceChildren(icon(settings.muted ? 'mute' : 'mic'));
  $('deafen').setAttribute('aria-pressed', String(settings.deafened));
  $('deafen').setAttribute('aria-label', settings.deafened ? 'Включить звук' : 'Отключить звук');
  $('join').classList.toggle('leave', !!stream);
  $('join').querySelector('span').textContent = stream ? 'Выйти из связи' : 'Включить голос';
  $('join').querySelector('use').setAttribute('href', stream ? '#i-power' : '#i-arrow');
  $('call-indicator').classList.toggle('active', !!stream);
  $('call-title').textContent = stream ? 'Голос включён' : 'Голос выключен';
  const connected = [...connections.values()].filter(c => c.pc.connectionState === 'connected').length;
  $('call-subtitle').textContent = stream ? connected ? `Голосовая связь: ${connected}` : 'Нет подключённых собеседников' : 'Включите голос для разговора';
  renderRoomSettings();
}
function renderRoomSettings() {
  if (!roomGate) return;
  roomGate.select(settings.roomPeer || '');
  const select = $('room-peer');
  const options = [new Option('Не сопрягать', ''), ...peers.map(peer => new Option(peer.name, peer.id))];
  if (settings.roomPeer && !peers.some(peer => peer.id === settings.roomPeer)) options.push(new Option('Сохранённый участник · не в сети', settings.roomPeer));
  select.replaceChildren(...options); select.value = settings.roomPeer || '';
  for (const [id, value] of [['room-delay', settings.roomDelayMs ?? 300], ['room-hold', settings.roomHoldMs ?? 450]]) {
    if (document.activeElement !== $(id)) $(id).value = value;
    $(`${id}-value`).textContent = `${$(id).value} мс`;
  }
  renderRoomStatus();
}
function renderRoomStatus() {
  const partner = peers.find(peer => peer.id === settings.roomPeer)?.name || 'второй участник';
  const labels = { off: 'Сопряжение выключено', disconnected: 'Участник не в голосовой связи · микрофон доступен', waiting: 'Ждём взаимный выбор и поддержку сопряжения · микрофон доступен', ready: 'Сопряжение активно · сравниваем уровни', selected: 'Ваш микрофон громче · передаём его', suppressed: `Громче ${partner} · ваш микрофон временно приглушён` };
  const text = !stream ? 'Голос выключен · сопряжение не передаёт звук' : settings.muted || settings.deafened ? 'Микрофон отключён · звук не передаётся' : localView?.state === 'transition' ? `Переключаем микрофоны · ждём завершения задержки` : labels[roomState.status] || labels.off;
  if ($('room-status').textContent !== text) $('room-status').textContent = text;
  const timing = settings.roomPeer ? `Ваша задержка звука: ${settings.roomDelayMs ?? 300} мс · удержание пары: ${roomState.holdMs ?? settings.roomHoldMs ?? 450} мс` : 'Настройки сохраняются и применяются только при сопряжении.';
  if ($('room-effective').textContent !== timing) $('room-effective').textContent = timing;
}
function applyTheme() { document.body.dataset.theme = resolvedTheme(settings.theme, darkPreference.matches); $('theme').value = settings.theme; }
function renderOverlaySettings() {
  $('overlay-enabled').checked = settings.overlay.enabled; $('overlay-locked').checked = settings.overlay.locked;
  $('overlay-opacity').value = settings.overlay.opacity; $('overlay-opacity-value').textContent = `${settings.overlay.opacity}%`;
}
function populateDisplays(displays) {
  const selected = $('overlay-display').value;
  $('overlay-display').replaceChildren(...displays.map(display => new Option(`${display.label} (${display.width} × ${display.height})`, String(display.id))));
  if (displays.some(display => String(display.id) === selected)) $('overlay-display').value = selected;
}
function applyPlayback() {
  for (const [id, connection] of connections) {
    if (connection.mix) setGain(audioContext, connection.mix.gain, playbackGain(settings, id));
    if (connection.audio) connection.audio.muted = settings.deafened;
  }
}
function applyMicVolume() {
  if (micMix && micMix.silent !== (microphoneGain(settings) === 0)) {
    micMix.roomAudio?.flush(); micMix.silent = microphoneGain(settings) === 0;
  }
  if (micMix) setGain(audioContext, micMix.gain, microphoneGain(settings));
  micMix?.normalizer?.setEnabled(settings.autoGainControl);
  $('autoGainControl').checked = settings.autoGainControl;
  $('mic-volume-value').textContent = `${settings.micVolume}%`;
}
function applyRoomAudio(mix = micMix, state = roomState) {
  if (!mix?.roomAudio) return;
  mix.roomAudio.setLookahead((settings.roomDelayMs ?? 300) / 1000);
  mix.roomAudio.setEnabled(['ready', 'selected', 'suppressed'].includes(state.status));
  mix.roomAudio.setSuppressed(state.gain === 0);
}
function constraints(device = settings.input) {
  return { audio: { deviceId: device !== 'default' ? { exact: device } : undefined, channelCount: 1, latency: { ideal: 0.01 }, echoCancellation: settings.echoCancellation, noiseSuppression: settings.noiseSuppression, autoGainControl: false }, video: false };
}
function renderQuality() {
  const profile = AUDIO_PROFILES[settings.quality];
  $('audio-quality').value = settings.quality;
  $('quality-details').textContent = `Opus · моно · пакет ${profile.packetMs} мс`;
  $('quality-hint').textContent = profile.hint;
  $('playout-buffer').value = String(settings.bufferMs);
}
async function applyAudioQuality(connection) {
  if (connection.pc.signalingState === 'closed') return;
  for (const receiver of connection.pc.getReceivers()) if (receiver.track?.kind === 'audio') setReceiverBuffer(receiver, settings.bufferMs);
  if (connection.pc.signalingState !== 'stable' || !connection.pc.currentRemoteDescription) return;
  for (const sender of connection.pc.getSenders()) {
    if (sender.track?.kind !== 'audio') continue;
    const parameters = sender.getParameters();
    if (!parameters.encodings?.length) continue;
    for (const encoding of parameters.encodings) encoding.maxBitrate = AUDIO_PROFILES[settings.quality].bitrate;
    await sender.setParameters(parameters);
  }
}
async function sendOffer(id, connection) {
  const { pc } = connection;
  if (connections.get(id) !== connection || pc.signalingState !== 'stable' || !connection.needsOffer) return;
  connection.needsOffer = false;
  await pc.setLocalDescription(await pc.createOffer());
  await signal(id, { description: audioDescription(pc.localDescription, settings.quality) });
}
function requestNegotiation(id) {
  const connection = connections.get(id);
  if (!connection) return;
  if (settings.id < id) { connection.needsOffer = true; enqueue(id, () => sendOffer(id, connection)); }
  else signal(id, { renegotiate: true }).catch(console.warn);
}
async function changeQuality() {
  const desired = normalizeQuality($('audio-quality').value);
  $('audio-quality').disabled = true;
  try {
    await save({ quality: desired }); renderQuality();
    await Promise.all([...connections].map(([id, connection]) => enqueue(id, () => applyAudioQuality(connection))));
    for (const id of connections.keys()) requestNegotiation(id);
    toast(`${AUDIO_PROFILES[desired].label} — включено`);
  } catch (error) { renderQuality(); showError(error, 'Не удалось изменить качество звука'); }
  finally { $('audio-quality').disabled = false; }
}
async function changeBuffer() {
  const desired = normalizeBuffer(Number($('playout-buffer').value));
  $('playout-buffer').disabled = true;
  try {
    await save({ bufferMs: desired });
    await Promise.all([...connections].map(([id, connection]) => enqueue(id, () => applyAudioQuality(connection))));
    toast(`Целевой буфер: ${desired} мс`);
  } catch (error) { showError(error, 'Не удалось изменить буфер'); }
  finally { renderQuality(); $('playout-buffer').disabled = false; }
}
async function devices() {
  const available = await navigator.mediaDevices.enumerateDevices();
  for (const [id, kind, saved] of [['input-device', 'audioinput', settings.input], ['output-device', 'audiooutput', settings.output]]) {
    const select = $(id); select.replaceChildren(new Option('По умолчанию в системе', 'default'));
    available.filter(d => d.kind === kind && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications').forEach((d, i) => select.add(new Option(d.label || `${kind === 'audioinput' ? 'Микрофон' : 'Устройство'} ${i + 1}`, d.deviceId)));
    select.value = [...select.options].some(o => o.value === saved) ? saved : 'default';
  }
}
function level(meter) {
  if (!meter) return 0;
  if (meter.float) meter.analyser.getFloatTimeDomainData(meter.data); else meter.analyser.getByteTimeDomainData(meter.data);
  let sum = 0; for (const value of meter.data) sum += (meter.float ? value : (value - 128) / 128) ** 2;
  return Math.sqrt(sum / meter.data.length);
}
function applyMute() {
  // Discard queued audio on both mute and unmute: speech from a muted interval
  // must never be replayed after the user enables the microphone again.
  micMix?.roomAudio?.flush();
  stream?.getAudioTracks().forEach(track => { track.enabled = !settings.muted && !settings.deafened; });
  applyPlayback();
  api.state({ active: !!stream, muted: settings.muted, deafened: settings.deafened }).catch(console.error);
  render();
}
async function join() {
  if (joining) return;
  if (stream) { await leave(); return; }
  joining = true; $('join').disabled = true; notice();
  let next;
  try {
    try { next = await navigator.mediaDevices.getUserMedia(constraints()); }
    catch (error) {
      if ((error.name === 'OverconstrainedError' || error.name === 'NotFoundError') && settings.input !== 'default') {
        next = await navigator.mediaDevices.getUserMedia(constraints('default')); await save({ input: 'default' }); toast('Микрофон заменён на системный');
      } else throw error;
    }
    audioContext ||= new AudioContext({ latencyHint: 'interactive' }); await audioContext.resume();
    captureStream = next; micMix = await createMicMix(next); applyRoomAudio(); stream = micMix.stream; micAnalyser = micMix.meter;
    watchTrack(captureStream); applyMute(); await devices(); syncConnections();
    checkCaptureProcessing(captureStream);
  } catch (error) {
    if (stream) await leave();
    else { micMix?.close(true); micMix = null; captureStream = null; next?.getTracks().forEach(track => track.stop()); }
    showError(error, 'Не удалось включить голос');
  }
  finally { joining = false; $('join').disabled = false; render(); }
}
async function createMicMix(input) {
  const normalizer = await createOutgoingNormalizer(audioContext, settings.autoGainControl);
  try {
    const mix = createGainStream(audioContext, input, microphoneGain(settings), false, true, normalizer);
    mix.silent = microphoneGain(settings) === 0; return mix;
  }
  catch (error) { normalizer.close(); throw error; }
}
function checkCaptureProcessing(input) {
  if (input.getAudioTracks()[0]?.getSettings().autoGainControl === true) notice('Устройство оставило встроенную автогромкость включённой. Она может влиять на сравнение микрофонов; проверьте обработку микрофона в системе.');
}
function watchTrack(mediaStream) {
  for (const track of mediaStream.getAudioTracks()) track.onended = () => { if (captureStream === mediaStream) { leave(); notice('Микрофон отключён от компьютера. Выберите доступное устройство и включите голос.'); } };
}
async function leave() {
  const old = stream; stream = null;
  old?.getTracks().forEach(track => track.stop()); micAnalyser = null;
  micMix?.close(true); micMix = null; captureStream = null;
  for (const id of [...connections.keys()]) closeConnection(id);
  await api.state({ active: false, muted: settings.muted, deafened: settings.deafened }); render();
}
async function switchInput() {
  const previous = settings.input;
  const desired = $('input-device').value;
  if (!stream) { await save({ input: desired }); return; }
  let next;
  let nextMix;
  try {
    next = await navigator.mediaDevices.getUserMedia(constraints(desired));
    nextMix = await createMicMix(next);
    applyRoomAudio(nextMix);
    const track = nextMix.stream.getAudioTracks()[0]; track.enabled = !settings.muted && !settings.deafened;
    await Promise.all([...connections.values()].map(connection => connection.pc.getSenders().find(sender => sender.track?.kind === 'audio')?.replaceTrack(track)));
    const oldMix = micMix; captureStream = next; micMix = nextMix; stream = nextMix.stream; oldMix.close(true);
    micAnalyser = micMix.meter; watchTrack(captureStream);
    await save({ input: desired }); await devices(); notice(); toast('Микрофон переключён');
    checkCaptureProcessing(captureStream);
  } catch (error) {
    if (stream && stream !== nextMix?.stream) {
      const previousTrack = stream.getAudioTracks()[0];
      await Promise.allSettled([...connections.values()].map(connection => connection.pc.getSenders().find(sender => sender.track?.kind === 'audio')?.replaceTrack(previousTrack)));
      nextMix?.close(true); next?.getTracks().forEach(t => t.stop());
    }
    $('input-device').value = previous; showError(error, 'Не удалось переключить микрофон');
  }
}
async function outputTo(audio, output = settings.output) { if (typeof audio.setSinkId === 'function') await audio.setSinkId(output === 'default' ? '' : output); }
async function switchOutput() {
  const previous = settings.output; const desired = $('output-device').value;
  try {
    const probe = new Audio(); await outputTo(probe, desired);
    await Promise.all([...connections.values()].filter(c => c.audio).map(c => outputTo(c.audio, desired)));
    await save({ output: desired }); notice(); toast('Устройство вывода переключено');
  } catch (error) {
    await Promise.allSettled([...connections.values()].filter(c => c.audio).map(c => outputTo(c.audio, previous)));
    $('output-device').value = previous; showError(error, 'Не удалось переключить наушники');
  }
}
function enqueue(id, callback) {
  const operation = (queues.get(id) || Promise.resolve()).then(callback).catch(error => { console.warn('WebRTC', error); });
  queues.set(id, operation); operation.finally(() => { if (queues.get(id) === operation) queues.delete(id); });
  return operation;
}
async function signal(id, payload) { const sent = await api.signal(id, payload); if (!sent) throw new Error('Участник временно недоступен'); }
function createConnection(id) {
  if (connections.has(id)) return connections.get(id);
  if (!stream) return;
  const pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: 'max-bundle' });
  const connection = { pc, candidates: [], created: Date.now(), latency: null };
  connections.set(id, connection);
  stream.getTracks().forEach(track => {
    const sender = pc.addTrack(track, stream);
    const transceiver = pc.getTransceivers().find(value => value.sender === sender);
    const opus = RTCRtpSender.getCapabilities('audio')?.codecs.filter(codec => codec.mimeType.toLowerCase() === 'audio/opus');
    if (opus?.length && transceiver?.setCodecPreferences) transceiver.setCodecPreferences(opus);
  });
  pc.onicecandidate = event => { if (event.candidate) signal(id, { candidate: event.candidate.toJSON() }).catch(console.warn); };
  pc.ontrack = async event => {
    if (connections.get(id) !== connection) return;
    setReceiverBuffer(event.receiver, settings.bufferMs);
    const media = event.streams[0] || new MediaStream([event.track]);
    // Chromium needs the remote track attached to a media element to drive its
    // receive playout clock reliably before Web Audio can meter/process it.
    if (connection.clock) { connection.clock.pause(); connection.clock.srcObject = null; }
    connection.clock = new Audio(); connection.clock.srcObject = media; connection.clock.volume = 0;
    connection.clock.play().catch(console.warn);
    if (connection.audio) { connection.audio.pause(); connection.audio.srcObject = null; }
    connection.mix?.close(); connection.meter?.source.disconnect();
    connection.mix = createGainStream(audioContext, media, playbackGain(settings, id), true);
    connection.meter = connection.mix.meter;
    const audio = new Audio(); connection.audio = audio; audio.autoplay = true; audio.srcObject = connection.mix.stream; audio.volume = 1; audio.muted = settings.deafened;
    try { await outputTo(audio); } catch { try { await outputTo(audio, 'default'); } catch {} notice('Выбранные наушники недоступны. Используется системное устройство вывода.'); }
    try { await audio.play(); } catch (error) { showError(error, 'Не удалось воспроизвести голос'); }
  };
  pc.onconnectionstatechange = () => { if (pc.connectionState === 'connected') enqueue(id, () => applyAudioQuality(connection)); render(); };
  pc.onnegotiationneeded = () => requestNegotiation(id);
  pc.onsignalingstatechange = () => { if (pc.signalingState === 'stable' && connection.needsOffer && settings.id < id) enqueue(id, () => sendOffer(id, connection)); };
  return connection;
}
function closeConnection(id) {
  const connection = connections.get(id); if (!connection) return;
  connections.delete(id); connection.pc.onconnectionstatechange = null; connection.pc.ontrack = null; connection.pc.onicecandidate = null; connection.pc.onnegotiationneeded = null; connection.pc.onsignalingstatechange = null; connection.pc.close();
  if (connection.audio) { connection.audio.pause(); connection.audio.srcObject = null; }
  if (connection.clock) { connection.clock.pause(); connection.clock.srcObject = null; }
  connection.meter?.source.disconnect();
  connection.mix?.close();
}
function syncConnections() {
  for (const id of transmissions.keys()) if (!peers.some(peer => peer.id === id && peer.active && peer.connected)) transmissions.delete(id);
  for (const id of connections.keys()) { const peer = peers.find(p => p.id === id); if (!stream || !peer?.active || !peer.connected) closeConnection(id); }
  if (stream) for (const peer of peers) if (peer.active && peer.connected) createConnection(peer.id);
  render();
}
function receiveSignal({ from, payload }) {
  if (payload.transmission) {
    if (peers.some(peer => peer.id === from && peer.connected && peer.active)) {
      const frame = acceptTransmission(payload.transmission, transmissions.get(from), performance.now());
      if (frame) transmissions.set(from, frame);
    }
    return;
  }
  if (payload.roomMic) {
    if (peers.some(peer => peer.id === from && peer.connected)) roomGate.receive(from, payload.roomMic, performance.now());
    return;
  }
  if (!stream || !peers.some(peer => peer.id === from && peer.connected)) return;
  enqueue(from, async () => {
    if (payload.reset) { closeConnection(from); syncConnections(); return; }
    const connection = createConnection(from); if (!connection) return;
    if (payload.renegotiate) { if (settings.id < from) requestNegotiation(from); return; }
    const { pc } = connection;
    if (payload.description) {
      const description = payload.description;
      if (!['offer', 'answer'].includes(description.type) || typeof description.sdp !== 'string') return;
      await pc.setRemoteDescription(description);
      for (const candidate of connection.candidates.splice(0)) await pc.addIceCandidate(candidate);
      if (description.type === 'offer') { await pc.setLocalDescription(await pc.createAnswer()); await signal(from, { description: audioDescription(pc.localDescription, settings.quality) }); }
      await applyAudioQuality(connection);
    } else if (payload.candidate) {
      if (pc.remoteDescription) await pc.addIceCandidate(payload.candidate); else if (connection.candidates.length < 64) connection.candidates.push(payload.candidate);
    }
  });
}
async function toggleMute() { await save({ muted: !settings.muted }); applyMute(); }
async function toggleDeafen() { await save({ deafened: !settings.deafened }); applyMute(); }
function updateMeters() {
  roomGate.select(settings.roomPeer || '');
  roomGate.configure(settings.roomHoldMs);
  const pair = peers.find(peer => peer.id === settings.roomPeer);
  const eligible = !!stream && !settings.muted && !settings.deafened && microphoneGain(settings) > 0;
  const rawLevel = eligible ? Math.min(1, level(micMix?.raw)) : 0;
  const nextRoomState = roomGate.tick(rawLevel, eligible, !!pair?.connected && !!pair?.active, performance.now());
  applyRoomAudio(micMix, nextRoomState);
  roomState = nextRoomState;
  if (stream && pair?.connected) api.signal(pair.id, { roomMic: roomState.frame }).catch(console.warn);
  const local = stream && !settings.muted && !settings.deafened ? level(micAnalyser) : 0;
  const connected = [...connections.values()].some(connection => connection.pc.connectionState === 'connected');
  const ownState = localTransmission({ active: !!stream, muted: settings.muted, deafened: settings.deafened,
    connected, gain: micMix?.gain.gain.value, roomGain: micMix?.roomAudio?.gate.gain.value,
    closing: micMix?.roomAudio?.suppressed, zeroVolume: microphoneGain(settings) === 0 });
  const levels = [{ id: settings.id, level: local, transmission: ownState }];
  const now = performance.now();
  for (const peer of peers) {
    const connection = connections.get(peer.id);
    const state = remoteTransmission(peer, transmissions.get(peer.id), connection?.pc.connectionState === 'connected', now);
    levels.push({ id: peer.id, level: peer.active && !peer.muted && !peer.deafened ? level(connection?.meter) : 0, transmission: state });
  }
  for (const person of levels) {
    const open = ['open', 'unknown'].includes(person.transmission);
    const voice = voiceActivity(open ? person.level : 0, open ? activity.get(person.id) : {}, now);
    activity.set(person.id, voice);
    const view = transmissionView(person.transmission, person.level, voice);
    person.level = view.level;
    if (person.id === settings.id) localView = view;
    const row = peerNodes.get(person.id);
    if (row) {
      row.transmissionView = view; row.dataset.transmission = view.state;
      row.classList.toggle('speaking', view.speaking); row.classList.toggle('loud', view.loud);
      row.refs.badge.textContent = view.badge; row.refs.badge.title = view.label; row.refs.status.textContent = view.label;
    }
  }
  for (const [id, value] of [['mic-meter', localView.level], ['raw-meter', stream ? level(micMix?.raw) : 0]]) {
    const count = Math.min(16, Math.round(Math.sqrt(value) * 27));
    $(id).querySelectorAll('i').forEach((node, i) => node.classList.toggle('on', i < count));
  }
  $('mic-label').textContent = localView.badge;
  $('mic-label').dataset.transmission = localView.state;
  renderRoomStatus();
  const wireState = ['closed', 'muted', 'deafened'].includes(ownState) ? 'closed' : ownState === 'transition' ? 'transition' : 'open';
  if (stream && (now - lastTransmission > 350 || wireState !== lastTransmissionState)) {
    lastTransmission = now; lastTransmissionState = wireState;
    const frame = { v: 1, epoch: transmissionEpoch, seq: transmissionSeq++, state: wireState };
    for (const peer of peers) if (peer.connected && peer.active) api.signal(peer.id, { transmission: frame }).catch(console.warn);
  }
  if (settings.overlay.enabled && performance.now() - lastOverlayUpdate > 110) { lastOverlayUpdate = performance.now(); api.overlayLevels(levels).catch(console.warn); }
  if (running) meterTick = window.setTimeout(updateMeters, settings.roomPeer ? 30 : 70);
}
async function stats() {
  if (!running) return;
  for (const [id, connection] of connections) {
    if (connection.pc.connectionState === 'connected') {
      try { const values = await connection.pc.getStats(); for (const report of values.values()) if (report.type === 'candidate-pair' && report.state === 'succeeded' && report.currentRoundTripTime != null) connection.latency = Math.round(report.currentRoundTripTime * 1000); } catch {}
    } else if (settings.id < id && Date.now() - connection.created > 14000) {
      closeConnection(id); signal(id, { reset: true }).catch(console.warn); syncConnections();
    }
  }
  render();
}
function renderUpdate(state) {
  $('app-updates').hidden = !state;
  $('app-update-indicator').hidden = !state?.version;
  if (!state) return;
  const { status, version, failed } = state;
  const message = {
    checking: 'Проверяем обновления…',
    available: failed ? `Не удалось обновить LanParty до версии ${version}. Можно повторить.` : `Доступна версия ${version}.`,
    downloading: `Скачиваем версию ${version}…`,
    current: 'У вас последняя версия.',
    installing: 'Устанавливаем обновление и перезапускаем LanParty…',
    error: 'Не удалось проверить обновления. Попробуйте ещё раз.'
  }[status] || '';
  const button = $('app-update-action');
  const statusLine = $('app-update-status');
  button.disabled = ['checking', 'downloading', 'installing'].includes(status);
  button.textContent = version ? 'Обновить' : 'Проверить обновления';
  button.onclick = () => (status === 'available' ? api.installUpdate() : api.checkForUpdate())
    .catch(() => toast('Не удалось запустить обновление LanParty'));
  statusLine.hidden = !message;
  statusLine.textContent = message;
}

async function init() {
  const data = await api.init(); settings = data.settings; peers = data.peers;
  renderUpdate(data.update);
  api.on('update-state', renderUpdate);
  roomGate = new RoomMicGate(settings.id); roomGate.select(settings.roomPeer || '');
  settings.quality = normalizeQuality(settings.quality); settings.bufferMs = normalizeBuffer(settings.bufferMs); renderQuality();
  settings.friendVolumes ||= {}; settings.micVolume ??= 100; applyTheme(); renderOverlaySettings();
  $('nickname').value = settings.name; $('version').textContent = `v${data.version}`;
  $('volume').value = settings.volume; $('volume-value').textContent = `${settings.volume}%`;
  $('mic-volume').value = settings.micVolume; applyMicVolume();
  populateDisplays(data.displays || []);
  for (const key of ['noiseSuppression', 'echoCancellation', 'autoGainControl']) $(key).checked = settings[key];
  updateNetwork(data.network); await devices(); render();
  api.on('peers', value => { peers = value; syncConnections(); });
  api.on('signal', receiveSignal); api.on('diagnostic', updateNetwork); api.on('toggle-mute', toggleMute);
  api.on('settings-changed', value => { settings = value; renderOverlaySettings(); applyTheme(); applyPlayback(); applyMicVolume(); render(); });
  api.on('theme-updated', () => applyTheme()); darkPreference.addEventListener('change', applyTheme);
  api.on('displays-changed', populateDisplays);
  $('profile-form').addEventListener('submit', async event => { event.preventDefault(); await save({ name: $('nickname').value }); $('nickname').value = settings.name; render(); toast('Ник сохранён'); });
  $('nickname').addEventListener('blur', () => { if ($('nickname').value.trim() && $('nickname').value !== settings.name) $('profile-form').requestSubmit(); });
  $('join').addEventListener('click', join); $('mute').addEventListener('click', toggleMute); $('deafen').addEventListener('click', toggleDeafen);
  $('input-device').addEventListener('change', switchInput); $('output-device').addEventListener('change', switchOutput);
  $('audio-quality').addEventListener('change', changeQuality);
  $('playout-buffer').addEventListener('change', changeBuffer);
  $('volume').addEventListener('input', () => { const value = Number($('volume').value); settings.volume = value; $('volume-value').textContent = `${value}%`; applyPlayback(); });
  $('volume').addEventListener('change', () => save({ volume: Number($('volume').value) }));
  $('mic-volume').addEventListener('input', () => { settings.micVolume = Number($('mic-volume').value); applyMicVolume(); });
  $('mic-volume').addEventListener('change', () => save({ micVolume: Number($('mic-volume').value) }));
  $('theme').addEventListener('change', async () => { await save({ theme: $('theme').value }); applyTheme(); });
  for (const [id, key] of [['room-delay', 'roomDelayMs'], ['room-hold', 'roomHoldMs']]) {
    $(id).addEventListener('input', () => { $(`${id}-value`).textContent = `${$(id).value} мс`; });
    $(id).addEventListener('change', async () => {
      try {
        await save({ [key]: Number($(id).value) });
        roomGate.configure(settings.roomHoldMs); applyRoomAudio(); renderRoomSettings();
      } catch (error) { showError(error, 'Не удалось сохранить настройки сопряжения'); }
    });
  }
  $('room-peer').addEventListener('change', async () => {
    const previous = settings.roomPeer;
    await save({ roomPeer: $('room-peer').value });
    if (previous && previous !== settings.roomPeer) api.signal(previous, { roomMic: { v: 1, partner: '' } }).catch(console.warn);
    roomGate.select(settings.roomPeer || ''); roomState = { gain: 1, status: settings.roomPeer ? 'waiting' : 'off' };
    applyMicVolume(); renderRoomSettings();
  });
  for (const [element, key] of [['overlay-enabled', 'enabled'], ['overlay-locked', 'locked']]) $(element).addEventListener('change', async () => { await save({ overlay: { [key]: $(element).checked } }); renderOverlaySettings(); });
  $('overlay-opacity').addEventListener('input', () => { $('overlay-opacity-value').textContent = `${$('overlay-opacity').value}%`; });
  $('overlay-opacity').addEventListener('change', async () => { await save({ overlay: { opacity: Number($('overlay-opacity').value) } }); renderOverlaySettings(); });
  $('overlay-display').addEventListener('change', () => api.overlayDisplay(Number($('overlay-display').value)));
  $('autoGainControl').addEventListener('change', async () => {
    try { await save({ autoGainControl: $('autoGainControl').checked }); applyMicVolume(); }
    catch (error) { $('autoGainControl').checked = settings.autoGainControl; showError(error, 'Не удалось изменить автогромкость'); }
  });
  for (const key of ['noiseSuppression', 'echoCancellation']) $(key).addEventListener('change', async () => {
    const previous = settings[key]; const desired = $(key).checked;
    try {
      if (captureStream) {
        const track = captureStream.getAudioTracks()[0];
        await track.applyConstraints({ ...track.getConstraints(), [key]: desired, autoGainControl: false });
        checkCaptureProcessing(captureStream);
      }
      await save({ [key]: desired });
    }
    catch (error) { $(key).checked = previous; showError(error, 'Не удалось изменить обработку голоса'); }
  });
  $('refresh').addEventListener('click', async () => { updateNetwork(await api.refresh()); toast('Ищем друзей в локальной сети'); });
  $('copy-diagnostics').addEventListener('click', async () => { await api.diagnostics(); toast('Диагностика скопирована'); });
  navigator.mediaDevices.addEventListener('devicechange', async () => {
    await devices();
    if (settings.output !== 'default' && $('output-device').value === 'default') { for (const c of connections.values()) if (c.audio) outputTo(c.audio, 'default').catch(console.warn); toast('Наушники отключены. Звук переключён на системное устройство.'); }
  });
  running = true; updateMeters(); setInterval(stats, 4000);
}
window.addEventListener('beforeunload', () => { running = false; clearTimeout(meterTick); micMix?.close(true); stream?.getTracks().forEach(track => track.stop()); for (const id of connections.keys()) closeConnection(id); });
init().catch(error => showError(error, 'Ошибка запуска'));
