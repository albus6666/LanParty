import { RoomAudioGate } from './room-audio.mjs';
export function createGainStream(context, input, amount, meterBeforeGain = false, rawMeter = false, normalizer = null) {
  const source = context.createMediaStreamSource(input);
  const gain = context.createGain();
  gain.channelCount = 1; gain.channelCountMode = 'explicit'; gain.gain.value = amount;
  const output = context.createMediaStreamDestination(); output.channelCount = 1;
  const analyser = context.createAnalyser(); analyser.fftSize = 256;
  let roomAudio = null;
  if (meterBeforeGain) { source.connect(analyser); analyser.connect(gain); gain.connect(output); }
  else {
    if (rawMeter) {
      roomAudio = new RoomAudioGate(context, source, normalizer?.node || gain);
      normalizer?.node.connect(gain);
    } else source.connect(gain);
    gain.connect(analyser);
    analyser.connect(output);
  }
  const meter = { analyser, source, data: new Uint8Array(analyser.fftSize) };
  const rawAnalyser = rawMeter ? context.createAnalyser() : null;
  if (rawAnalyser) { rawAnalyser.fftSize = 256; source.connect(rawAnalyser); }
  const raw = rawAnalyser ? { analyser: rawAnalyser, source, data: new Float32Array(rawAnalyser.fftSize), float: true } : null;
  return { input, source, gain, output, meter, raw, roomAudio, normalizer, stream: output.stream, close(stopInput = false) {
    roomAudio?.close();
    normalizer?.close();
    rawAnalyser?.disconnect();
    source.disconnect(); gain.disconnect(); analyser.disconnect(); output.stream.getTracks().forEach(track => track.stop());
    if (stopInput) input.getTracks().forEach(track => track.stop());
  } };
}
export function setGain(context, node, amount) {
  node.gain.cancelAndHoldAtTime(context.currentTime);
  node.gain.linearRampToValueAtTime(amount, context.currentTime + .012);
}
