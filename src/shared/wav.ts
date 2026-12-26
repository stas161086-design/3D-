export interface WavPcm {
  sampleRate: number;
  channels: number;
  samples: Float32Array[];
}

function writeString(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
}

export function encodeWav(pcm: WavPcm): Uint8Array {
  const channels = pcm.channels;
  const frames = pcm.samples[0]?.length ?? 0;
  const bytesPerSample = 2;
  const dataSize = frames * channels * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  writeString(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, "WAVE");
  writeString(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, pcm.sampleRate, true);
  view.setUint32(28, pcm.sampleRate * channels * bytesPerSample, true);
  view.setUint16(32, channels * bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeString(view, 36, "data");
  view.setUint32(40, dataSize, true);
  let offset = 44;
  for (let i = 0; i < frames; i++) {
    for (let ch = 0; ch < channels; ch++) {
      const sample = Math.max(-1, Math.min(1, pcm.samples[ch]?.[i] ?? 0));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Uint8Array(buffer);
}

export function decodeWav(bytes: Uint8Array): WavPcm {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (tag !== "RIFF") throw new Error("Not a WAV file");
  const channels = view.getUint16(22, true);
  const sampleRate = view.getUint32(24, true);
  const bits = view.getUint16(34, true);
  let offset = 12;
  let dataOffset = -1;
  let dataSize = 0;
  while (offset + 8 <= bytes.length) {
    const id = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
    const size = view.getUint32(offset + 4, true);
    if (id === "data") {
      dataOffset = offset + 8;
      dataSize = size;
      break;
    }
    offset += 8 + size + (size % 2);
  }
  if (dataOffset < 0) throw new Error("WAV data chunk missing");
  const bytesPerSample = bits / 8;
  const frames = Math.floor(dataSize / (channels * bytesPerSample));
  const samples = Array.from({ length: channels }, () => new Float32Array(frames));
  for (let i = 0; i < frames; i++) {
    for (let ch = 0; ch < channels; ch++) {
      const index = dataOffset + (i * channels + ch) * bytesPerSample;
      let value = 0;
      if (bits === 16) value = view.getInt16(index, true) / 0x8000;
      else if (bits === 8) value = (view.getUint8(index) - 128) / 128;
      else if (bits === 24) {
        const b0 = view.getUint8(index);
        const b1 = view.getUint8(index + 1);
        const b2 = view.getInt8(index + 2);
        value = ((b2 << 16) | (b1 << 8) | b0) / 0x800000;
      } else if (bits === 32) value = view.getFloat32(index, true);
      samples[ch][i] = value;
    }
  }
  return { sampleRate, channels, samples };
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function mixToStereo(pcm: WavPcm): WavPcm {
  if (pcm.channels === 2) return pcm;
  const mono = pcm.samples[0] ?? new Float32Array();
  return { sampleRate: pcm.sampleRate, channels: 2, samples: [mono, mono.slice()] };
}
