const modules = new WeakMap();
export async function createOutgoingNormalizer(context, enabled) {
  if (!modules.has(context)) {
    const loaded = context.audioWorklet.addModule(new URL('./voice-normalizer-worklet.js', import.meta.url).href);
    modules.set(context, loaded);
    loaded.catch(() => modules.delete(context));
  }
  await modules.get(context);
  const node = new AudioWorkletNode(context, 'outgoing-voice-normalizer', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit', parameterData: { enabled: enabled ? 1 : 0 } });
  return {
    node,
    setEnabled(value) {
      const param = node.parameters.get('enabled'), desired = value ? 1 : 0;
      if (param.value !== desired) param.setValueAtTime(desired, context.currentTime);
    },
    close() { node.port.postMessage('stop'); node.disconnect(); node.port.close(); }
  };
}
