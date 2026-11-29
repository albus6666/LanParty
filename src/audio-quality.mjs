export const AUDIO_PROFILES = Object.freeze({
  '6k': Object.freeze({ label: 'Минимум · 6 кбит/с', bitrate: 6000, packetMs: 10, playbackRate: 8000, hint: 'Самый экономный режим. Речь заметно упрощается.' }),
  '8k': Object.freeze({ label: 'Экономный · 8 кбит/с', bitrate: 8000, packetMs: 10, playbackRate: 8000, hint: 'Узкая полоса голоса с небольшим расходом сети.' }),
  '12k': Object.freeze({ label: 'Речь · 12 кбит/с', bitrate: 12000, packetMs: 10, playbackRate: 16000, hint: 'Небольшой битрейт для голосового общения в играх.' }),
  '16k': Object.freeze({ label: 'Чёткая речь · 16 кбит/с', bitrate: 16000, packetMs: 10, playbackRate: 16000, hint: 'Разборчивая речь. Режим по умолчанию.' }),
  '24k': Object.freeze({ label: 'Хороший голос · 24 кбит/с', bitrate: 24000, packetMs: 10, playbackRate: 24000, hint: 'Больше деталей голоса при умеренном битрейте.' }),
  '32k': Object.freeze({ label: 'Лучший голос · 32 кбит/с', bitrate: 32000, packetMs: 10, playbackRate: 48000, hint: 'Максимальное качество голоса в этом приложении.' })
});

export function normalizeQuality(value) {
  const legacy = { fast: '16k', balanced: '24k', high: '32k' };
  return Object.hasOwn(AUDIO_PROFILES, value) ? value : Object.hasOwn(legacy, value) ? legacy[value] : '16k';
}

export function normalizeBuffer(value) { return [10, 20, 40, 60].includes(value) ? value : 10; }

// RFC 7587: ptime and the Opus fmtp parameters express receive preferences.
// Only the signaled audio section changes; ICE, DTLS, video and payload IDs stay intact.
export function audioDescription(description, quality) {
  const profile = AUDIO_PROFILES[normalizeQuality(quality)];
  const sections = description.sdp.split(/(?=^m=)/m);
  const sdp = sections.map(section => {
    if (!section.startsWith('m=audio ')) return section;
    const lines = section.split(/\r?\n/).filter(Boolean);
    const opus = lines.map(line => /^a=rtpmap:(\d+) opus\/48000(?:\/\d+)?$/i.exec(line)).filter(Boolean).map(match => match[1]);
    if (!opus.length) return section;
    const updated = lines.filter(line => !/^a=(?:maxptime|ptime):/.test(line));
    const preferences = { minptime: profile.packetMs, maxaveragebitrate: profile.bitrate, maxplaybackrate: profile.playbackRate, stereo: 0, 'sprop-stereo': 0, useinbandfec: 1, usedtx: 0 };
    for (const payload of opus) {
      const prefix = `a=fmtp:${payload} `;
      const index = updated.findIndex(line => line.startsWith(prefix));
      const params = new Map((index >= 0 ? updated[index].slice(prefix.length) : '').split(';').filter(Boolean).map(part => { const [key, ...value] = part.trim().split('='); return [key.toLowerCase(), value.join('=')]; }));
      for (const [key, value] of Object.entries(preferences)) params.set(key, String(value));
      const line = prefix + [...params].map(([key, value]) => `${key}=${value}`).join(';');
      if (index < 0) updated.push(line); else updated[index] = line;
    }
    updated.push(`a=ptime:${profile.packetMs}`, `a=maxptime:${profile.packetMs}`);
    return updated.join('\r\n') + '\r\n';
  }).join('');
  return { type: description.type, sdp };
}

export function setReceiverBuffer(receiver, bufferMs) {
  const target = normalizeBuffer(bufferMs);
  // This is a target, not a guarantee of total microphone-to-headphones delay.
  if ('jitterBufferTarget' in receiver) receiver.jitterBufferTarget = target;
  else if ('playoutDelayHint' in receiver) receiver.playoutDelayHint = target / 1000;
}
