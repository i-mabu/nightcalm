import assert from 'node:assert/strict';
import {Readable, Writable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {test} from 'node:test';
import prism from 'prism-media';

const RATE = 48000;
const CHANNELS = 2;
const FRAME_SIZE = 960;

function sinePcm(
  seconds: number,
  frequency: number,
  amplitude: number,
): Buffer {
  const frames = RATE * seconds;
  const pcm = Buffer.alloc(frames * CHANNELS * 2);
  for (let i = 0; i < frames; i++) {
    const sample = Math.round(
      Math.sin((2 * Math.PI * frequency * i) / RATE) * amplitude,
    );
    pcm.writeInt16LE(sample, i * 4);
    pcm.writeInt16LE(sample, i * 4 + 2);
  }
  return pcm;
}

test('prism.opus: opusscript で 48kHz ステレオを往復変換できる', async () => {
  const pcm = sinePcm(1, 440, 12000);

  const packets: Buffer[] = [];
  await pipeline(
    Readable.from([pcm]),
    new prism.opus.Encoder({
      rate: RATE,
      channels: CHANNELS,
      frameSize: FRAME_SIZE,
    }),
    new Writable({
      objectMode: true,
      write(chunk: Buffer, _encoding, callback) {
        packets.push(chunk);
        callback();
      },
    }),
  );

  assert.equal(prism.opus.Encoder.type, 'opusscript');
  assert.equal(packets.length, RATE / FRAME_SIZE);
  assert.ok(packets.every(packet => packet.length > 0));

  const chunks: Buffer[] = [];
  await pipeline(
    Readable.from(packets),
    new prism.opus.Decoder({
      rate: RATE,
      channels: CHANNELS,
      frameSize: FRAME_SIZE,
    }),
    new Writable({
      write(chunk: Buffer, _encoding, callback) {
        chunks.push(chunk);
        callback();
      },
    }),
  );
  assert.equal(prism.opus.Decoder.type, 'opusscript');

  const decoded = Buffer.concat(chunks);
  assert.equal(decoded.length, pcm.length);

  const rms = (buffer: Buffer): number => {
    let sum = 0;
    for (let i = 0; i < buffer.length; i += 2) {
      const sample = buffer.readInt16LE(i);
      sum += sample * sample;
    }
    return Math.sqrt(sum / (buffer.length / 2));
  };
  const ratio = rms(decoded) / rms(pcm);
  assert.ok(ratio > 0.9 && ratio < 1.1, `RMS ratio ${ratio}`);

  let bestCorrelation = 0;
  for (let lag = 0; lag <= FRAME_SIZE / 2; lag++) {
    let dot = 0;
    let energyIn = 0;
    let energyOut = 0;
    for (let frame = FRAME_SIZE; frame + lag < RATE; frame++) {
      const input = pcm.readInt16LE(frame * 4);
      const output = decoded.readInt16LE((frame + lag) * 4);
      dot += input * output;
      energyIn += input * input;
      energyOut += output * output;
    }
    bestCorrelation = Math.max(
      bestCorrelation,
      dot / Math.sqrt(energyIn * energyOut),
    );
  }
  assert.ok(bestCorrelation > 0.99, `correlation ${bestCorrelation}`);
});
