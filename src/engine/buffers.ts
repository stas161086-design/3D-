import { base64ToBytes, decodeWav } from "../shared/wav";

const cache = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>();

export async function bufferFromWav(ctx: BaseAudioContext, wavBase64: string): Promise<AudioBuffer> {
  let bucket = cache.get(ctx);
  if (!bucket) {
    bucket = new Map();
    cache.set(ctx, bucket);
  }
  const key = `${wavBase64.length}:${wavBase64.slice(0, 48)}`;
  const cached = bucket.get(key);
  if (cached) return cached;
  const pcm = decodeWav(base64ToBytes(wavBase64));
  const buffer = ctx.createBuffer(Math.max(1, pcm.channels), Math.max(1, pcm.samples[0]?.length ?? 1), pcm.sampleRate);
  for (let ch = 0; ch < pcm.channels; ch++) buffer.copyToChannel(new Float32Array(pcm.samples[ch]), ch);
  bucket.set(key, buffer);
  return buffer;
}

export function clearBufferCache(): void {
  /* WeakMap entries disappear with their audio context. */
}
