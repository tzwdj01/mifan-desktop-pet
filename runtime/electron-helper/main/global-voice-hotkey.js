'use strict';
/**
 * 桌面 Helper 主进程全局语音快捷键管理：注册/换绑语音输入热键，并在录音中临时接管 Esc 取消。
 *
 * 绝不主动抢占窗口焦点（仅通过 webContents.send 通知主宠窗口）。
 * 依赖注入 globalShortcut 与 getTargetWindow，便于在纯 Node 单测中验证无冲突重绑与 Esc 生命周期。
 * @module dsh-pet/runtime/electron-helper/main/global-voice-hotkey
 */

/**
 * 创建全局语音快捷键控制器。
 *
 * @param deps.globalShortcut - Electron globalShortcut 实例。
 * @param deps.getTargetWindow - 获取主宠窗口的函数（不得调用 focus）。
 */
function createGlobalVoiceHotkey({ globalShortcut, getTargetWindow }) {
  let currentAccelerator = '';
  let activeRecording = false;
  let escapeRegistered = false;
  let lastEnabled = false;

  function notifyTarget(channel, payload) {
    const win = typeof getTargetWindow === 'function' ? getTargetWindow() : null;
    if (!win) return false;
    if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return false;
    if (!win.webContents || typeof win.webContents.send !== 'function') return false;
    win.webContents.send(channel, payload);
    return true;
  }

  function safeUnregister(accelerator) {
    if (!accelerator || !globalShortcut || typeof globalShortcut.unregister !== 'function') return;
    try {
      globalShortcut.unregister(accelerator);
    } catch {
      /* 注销异常静默兜底：退出或系统已回收时不阻断流程 */
    }
  }

  function unregisterCurrent() {
    if (!currentAccelerator) return;
    const prev = currentAccelerator;
    currentAccelerator = '';
    safeUnregister(prev);
  }

  function unregisterEscape() {
    if (!escapeRegistered) return;
    escapeRegistered = false;
    if (currentAccelerator !== 'Escape') safeUnregister('Escape');
  }

  function setRecording(recording) {
    const next = !!recording;
    if (next === activeRecording) return { active: activeRecording, escapeRegistered };
    activeRecording = next;
    if (!next) {
      unregisterEscape();
      return { active: activeRecording, escapeRegistered };
    }
    if (!escapeRegistered && globalShortcut && typeof globalShortcut.register === 'function') {
      try {
        escapeRegistered = !!globalShortcut.register('Escape', () => {
          setRecording(false);
          notifyTarget('pet:global-voice-trigger', { action: 'cancel' });
        });
      } catch {
        escapeRegistered = false;
      }
    }
    return { active: activeRecording, escapeRegistered };
  }

  function sync(cfg) {
    unregisterCurrent();
    const enabled = Boolean(cfg && cfg.enabled !== false && cfg.voiceHotkeyEnabled !== false);
    const rawAcc =
      cfg && typeof cfg.accelerator === 'string'
        ? cfg.accelerator
        : cfg && typeof cfg.voiceHotkey === 'string'
          ? cfg.voiceHotkey
          : '';
    const accelerator = rawAcc.trim();
    lastEnabled = enabled;
    if (!enabled || !accelerator) {
      return { ok: true, conflict: false, accelerator: '' };
    }
    if (!globalShortcut || typeof globalShortcut.register !== 'function') {
      return { ok: false, conflict: true, accelerator };
    }
    let registered = false;
    try {
      registered = !!globalShortcut.register(accelerator, () => {
        notifyTarget('pet:global-voice-trigger', { action: 'toggle' });
      });
    } catch {
      registered = false;
    }
    if (!registered) {
      currentAccelerator = '';
      notifyTarget('pet:voice-hotkey-conflict', { accelerator });
      return { ok: false, conflict: true, accelerator };
    }
    currentAccelerator = accelerator;
    return { ok: true, conflict: false, accelerator };
  }

  function unregisterAll() {
    activeRecording = false;
    unregisterEscape();
    unregisterCurrent();
  }

  return {
    sync,
    setRecording,
    unregisterAll,
    getState: () => ({
      enabled: lastEnabled,
      accelerator: currentAccelerator,
      activeRecording,
      escapeRegistered,
    }),
  };
}

module.exports = { createGlobalVoiceHotkey };
