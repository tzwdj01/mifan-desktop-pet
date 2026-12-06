/**
 * 端侧实时 VAD 状态机与 shared/index 导出测试。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import * as Shared from './index.ts';
import {
  DEFAULT_VAD_NO_SPEECH_MS,
  DEFAULT_VAD_SILENCE_MS,
  DEFAULT_VAD_SPEECH_THRESHOLD,
  MIN_RECORD_MS,
  RECORD_AUTO_STOP_REASONS,
  SILENCE_PEAK,
  createVadTracker,
} from './hear.ts';

describe('shared/hear createVadTracker', () => {
  test('默认参数：从未说话且累计时长达到 noSpeechTimeoutMs 时触发 no-speech', () => {
    const reasons: string[] = [];
    let speechStarts = 0;
    const vad = createVadTracker({
      onSpeechStart: () => {
        speechStarts += 1;
      },
      onAutoStop: (reason) => reasons.push(reason),
    });

    const stepMs = 1000;
    for (let i = 0; i < DEFAULT_VAD_NO_SPEECH_MS / stepMs - 1; i++) {
      assert.equal(vad.push(0.004, stepMs), null);
    }
    assert.equal(vad.hasSpeech(), false);
    assert.equal(vad.isStopped(), false);

    assert.equal(vad.push(DEFAULT_VAD_SPEECH_THRESHOLD, stepMs), 'no-speech');
    assert.equal(speechStarts, 0);
    assert.deepEqual(reasons, ['no-speech']);
    assert.equal(vad.isStopped(), true);

    // 停止后再推帧不再触发
    assert.equal(vad.push(0.5, 500), null);
    assert.equal(speechStarts, 0);
    assert.deepEqual(reasons, ['no-speech']);
  });

  test('检测到说话后短暂静音不停止，再次说话重置静音计时，连续静音达 silenceStopMs 触发 silence', () => {
    const reasons: string[] = [];
    let speechStarts = 0;
    const vad = createVadTracker({
      speechThreshold: 0.012,
      silenceStopMs: 1200,
      noSpeechTimeoutMs: 6000,
      onSpeechStart: () => {
        speechStarts += 1;
      },
      onAutoStop: (reason) => reasons.push(reason),
    });

    // 先静音 2000ms，尚未超时
    assert.equal(vad.push(0.002, 2000), null);
    assert.equal(vad.hasSpeech(), false);

    // Float32Array 超过阈值，触发一次 onSpeechStart
    const loud = new Float32Array([0, 0.05, -0.02]);
    assert.equal(vad.push(loud, 64), null);
    assert.equal(speechStarts, 1);
    assert.equal(vad.hasSpeech(), true);

    // 中间停顿 900ms（< 1200ms），不停止
    assert.equal(vad.push(0.001, 900), null);
    assert.equal(vad.silenceMs(), 900);
    assert.equal(vad.isStopped(), false);

    // 再次说话，静音计时清零，onSpeechStart 不重复触发
    assert.equal(vad.push(0.04, 100), null);
    assert.equal(speechStarts, 1);
    assert.equal(vad.silenceMs(), 0);

    // 连续静音满 1200ms 触发 silence
    assert.equal(vad.push(0.003, 600), null);
    assert.equal(vad.push(0.003, 600), 'silence');
    assert.deepEqual(reasons, ['silence']);
    assert.equal(vad.isStopped(), true);

    // reset 后可再次使用
    vad.reset();
    assert.equal(vad.isStopped(), false);
    assert.equal(vad.hasSpeech(), false);
    assert.equal(vad.elapsedMs(), 0);
  });

  test('默认常量与 shared/index 导出完整（供 build:desktop-core 暴露到 window.PetShared）', () => {
    assert.equal(DEFAULT_VAD_SPEECH_THRESHOLD, 0.012);
    assert.equal(DEFAULT_VAD_SILENCE_MS, 1200);
    assert.equal(DEFAULT_VAD_NO_SPEECH_MS, 6000);
    assert.deepEqual(RECORD_AUTO_STOP_REASONS, ['silence', 'no-speech']);
    assert.equal(typeof Shared.startRecording, 'function');
    assert.equal(typeof Shared.createVadTracker, 'function');
    assert.equal(typeof Shared.hearAudio, 'function');
    assert.equal(typeof Shared.toBase64, 'function');
    assert.equal(Shared.SILENCE_PEAK, SILENCE_PEAK);
    assert.equal(Shared.MIN_RECORD_MS, MIN_RECORD_MS);
    assert.deepEqual(Shared.RECORD_AUTO_STOP_REASONS, RECORD_AUTO_STOP_REASONS);
    assert.equal(typeof Shared.setChatVoiceAutoSend, 'function');
  });
});
