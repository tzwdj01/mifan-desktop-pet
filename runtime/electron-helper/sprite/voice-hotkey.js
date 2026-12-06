/**
 * 桌面 Helper 全局语音快捷键无焦点单次录音与发送：
 * 不开对话窗、不抢键盘焦点，只用气泡提示进度 → /voice/hear 识别 → POST /chat 发送。
 *
 * PetSprite 由 sprite.js 定义，本文件只往原型上挂方法，须在 sprite.js 之后、events.js 之前加载。
 * @module dsh-pet/runtime/electron-helper/sprite-voice-hotkey
 */
'use strict';

Object.assign(PetSprite.prototype, {
  ensureVoiceHotkeyState() {
    if (!this._voiceHotkey) {
      this._voiceHotkey = {
        phase: 'idle',
        recorder: null,
        maxTimer: null,
        cancelledEarly: false,
        stopEarly: false,
        mode: 'vad',
        silenceMs: 1200,
        seq: 0,
      };
    }
    return this._voiceHotkey;
  },

  setMainVoiceRecordingFlag(active) {
    if (window.petBridge && typeof window.petBridge.setVoiceHotkeyRecording === 'function') {
      window.petBridge.setVoiceHotkeyRecording(!!active);
    }
  },

  showVoiceStatusBubble(text, durationMs) {
    this.showWhisper(text, undefined, undefined, durationMs ?? 3500, false);
  },

  showVoiceHotkeyConflict(accelerator) {
    const label = typeof accelerator === 'string' && accelerator ? accelerator : '当前快捷键';
    this.showVoiceStatusBubble('⚠️ 全局语音快捷键「' + label + '」已被其他程序占用，请在设置中更换', 6000);
  },

  formatGlobalMicError(error) {
    const err = error && typeof error === 'object' ? error : null;
    const name = err && typeof err.name === 'string' ? err.name : '';
    const msg = error instanceof Error ? error.message : String(error ?? '');
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || /permission/i.test(msg)) {
      return '没有麦克风权限：请在系统隐私设置中允许访问麦克风后重试';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return '未检测到可用麦克风，请检查声音输入设备连接';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return '麦克风正被其他应用占用，请稍后重试';
    }
    return '打不开麦克风：' + msg;
  },

  formatGlobalHearFailure(outcome) {
    if (outcome.reason === 'unsupported') {
      return outcome.message || '语音识别尚未开启，请在「打开米饭设置」中配置';
    }
    if (outcome.reason === 'bad-request') return '音频没通过校验，请重试';
    if (outcome.reason === 'network') return '识别请求失败：' + outcome.message;
    return '识别失败：' + (outcome.message || '未知原因');
  },

  handleGlobalVoiceTrigger(payload, cfg) {
    const action = payload && payload.action === 'cancel' ? 'cancel' : 'toggle';
    const st = this.ensureVoiceHotkeyState();

    if (action === 'cancel') {
      this.setMainVoiceRecordingFlag(false);
      if (st.phase === 'starting') {
        st.seq += 1;
        st.cancelledEarly = true;
        st.stopEarly = false;
        st.phase = 'idle';
        this.showVoiceStatusBubble('已取消语音输入', 3000);
        return;
      }
      if (st.phase === 'recording') {
        st.seq += 1;
        if (st.maxTimer !== null) {
          clearTimeout(st.maxTimer);
          st.maxTimer = null;
        }
        if (st.recorder) {
          st.recorder.cancel();
          st.recorder = null;
        }
        st.phase = 'idle';
        this.showVoiceStatusBubble('已取消语音输入', 3000);
      }
      return;
    }

    if (st.phase === 'starting') {
      st.stopEarly = true;
      return;
    }
    if (st.phase === 'recording') {
      void this.finishGlobalVoiceCapture('manual');
      return;
    }
    if (st.phase === 'transcribing') {
      return;
    }
    void this.startGlobalVoiceCapture(cfg);
  },

  async startGlobalVoiceCapture(cfg) {
    if (typeof S.canRecord === 'function' && !S.canRecord()) {
      this.showVoiceStatusBubble('当前环境不支持麦克风录音', 4000);
      return;
    }
    const st = this.ensureVoiceHotkeyState();
    const seq = ++st.seq;
    const mode = cfg && cfg.voiceHotkeyMode === 'toggle' ? 'toggle' : 'vad';
    const rawSilence = cfg ? Number(cfg.voiceSilenceMs) : NaN;
    const silenceMs = Number.isInteger(rawSilence) && rawSilence >= 500 && rawSilence <= 4000 ? rawSilence : 1200;

    st.phase = 'starting';
    st.cancelledEarly = false;
    st.stopEarly = false;
    st.mode = mode;
    st.silenceMs = silenceMs;

    this.setMainVoiceRecordingFlag(true);
    this.showVoiceStatusBubble(
      mode === 'vad'
        ? '🎙️ 正在听你说…（说完停顿自动发 / 再按一次提前发 / Esc 取消）'
        : '🎙️ 正在听你说…（再按一次结束并发送 / Esc 取消）',
      S.MAX_RECORD_MS,
    );

    try {
      if (window.petBridge && typeof window.petBridge.ensureMicPermission === 'function') {
        const perm = await window.petBridge.ensureMicPermission();
        if (seq !== st.seq || st.cancelledEarly) {
          this.setMainVoiceRecordingFlag(false);
          return;
        }
        if (perm && perm.granted === false) {
          st.phase = 'idle';
          this.setMainVoiceRecordingFlag(false);
          this.showVoiceStatusBubble(perm.message || '麦克风权限未开启：请前往系统设置允许访问麦克风后重试', 5000);
          return;
        }
      }

      const recordOpts =
        mode === 'vad'
          ? {
              silenceStopMs: silenceMs,
              noSpeechTimeoutMs: S.DEFAULT_VAD_NO_SPEECH_MS,
              speechThreshold: S.DEFAULT_VAD_SPEECH_THRESHOLD,
              onAutoStop: (reason) => {
                if (seq !== st.seq || st.phase !== 'recording') return;
                void this.finishGlobalVoiceCapture(reason);
              },
            }
          : undefined;
      const recorder = await S.startRecording(recordOpts);
      if (seq !== st.seq || st.cancelledEarly) {
        recorder.cancel();
        this.setMainVoiceRecordingFlag(false);
        return;
      }

      st.recorder = recorder;
      st.phase = 'recording';
      if (st.maxTimer !== null) clearTimeout(st.maxTimer);
      st.maxTimer = setTimeout(() => {
        st.maxTimer = null;
        if (seq === st.seq && st.phase === 'recording') {
          void this.finishGlobalVoiceCapture('max');
        }
      }, S.MAX_RECORD_MS);

      if (st.stopEarly) {
        st.stopEarly = false;
        void this.finishGlobalVoiceCapture('manual');
      }
    } catch (error) {
      if (seq === st.seq) {
        st.phase = 'idle';
        this.setMainVoiceRecordingFlag(false);
        this.showVoiceStatusBubble(this.formatGlobalMicError(error), 4500);
      }
    }
  },

  async finishGlobalVoiceCapture(reason) {
    const st = this.ensureVoiceHotkeyState();
    const recorder = st.recorder;
    if (!recorder || st.phase !== 'recording') return;
    st.recorder = null;
    if (st.maxTimer !== null) {
      clearTimeout(st.maxTimer);
      st.maxTimer = null;
    }
    const seq = ++st.seq;
    this.setMainVoiceRecordingFlag(false);

    if (reason === 'no-speech') {
      recorder.cancel();
      st.phase = 'idle';
      this.showVoiceStatusBubble('没有检测到说话声，已结束录音', 3500);
      return;
    }
    if (reason === 'manual' && recorder.elapsedMs() < S.MIN_RECORD_MS) {
      recorder.cancel();
      st.phase = 'idle';
      this.showVoiceStatusBubble('录音太短，已取消', 2500);
      return;
    }

    st.phase = 'transcribing';
    this.showVoiceStatusBubble('🎙️ 正在识别…', 15000);
    try {
      const clip = await recorder.stop();
      if (seq !== st.seq) return;
      if (clip === null || clip.peak < S.SILENCE_PEAK) {
        this.showVoiceStatusBubble('没听到声音，检查一下麦克风', 3500);
        return;
      }
      const outcome = await S.hearAudio(BASE + '/voice/hear', S.toBase64(clip.wave));
      if (seq !== st.seq) return;
      if (!outcome.ok) {
        this.showVoiceStatusBubble(this.formatGlobalHearFailure(outcome), 4500);
        return;
      }
      const text = String(outcome.text || '').trim();
      if (!text) {
        this.showVoiceStatusBubble('没听清，再说一次', 3500);
        return;
      }
      this.showVoiceStatusBubble('📝 「' + text + '」', 4000);
      const chatUrl = BASE + '/chat?pet=' + encodeURIComponent(this.pet.id) + '&surface=desktop';
      const sent = await S.sendChat(chatUrl, text);
      if (!sent.ok) {
        this.showVoiceStatusBubble('对话失败：' + (sent.message || sent.reason), 4500);
      }
    } catch (error) {
      this.showVoiceStatusBubble('语音发送失败：' + (error instanceof Error ? error.message : String(error)), 4500);
    } finally {
      if (seq === st.seq) st.phase = 'idle';
    }
  },
});
