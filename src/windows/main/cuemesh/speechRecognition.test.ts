import { describe, expect, it } from 'vitest';
import {
  appendTranscript,
  nativeRecognitionError,
  recognitionError,
  recognitionStartError,
  recognitionText,
  type RecognitionEvent,
} from './speechRecognition';

describe('speechRecognition', () => {
  describe('appendTranscript', () => {
    it('ignores blank transcripts and seeds empty drafts', () => {
      expect(appendTranscript('Draft', '   ')).toBe('Draft');
      expect(appendTranscript('', '  hello  ')).toBe('hello');
    });

    it('inserts spaces between word boundaries and skips them where inappropriate', () => {
      expect(appendTranscript('Draft', 'replay')).toBe('Draft replay');
      expect(appendTranscript('Draft ', 'replay')).toBe('Draft replay');
      expect(appendTranscript('你好', '世界')).toBe('你好世界');
      expect(appendTranscript('hello', ', world')).toBe('hello, world');
      expect(appendTranscript('(', 'inside')).toBe('(inside');
      expect(appendTranscript('你好', '。')).toBe('你好。');
      expect(appendTranscript('（', '内容')).toBe('（内容');
    });
  });

  describe('recognitionText', () => {
    it('splits final results from resultIndex onward and collects interim transcripts', () => {
      const event: RecognitionEvent = {
        resultIndex: 1,
        results: [
          { isFinal: true, 0: { transcript: 'old' } },
          { isFinal: true, 0: { transcript: 'hello' } },
          { isFinal: true },
          { isFinal: true, 0: { transcript: 'world' } },
          { isFinal: false, 0: { transcript: '你好' } },
          { isFinal: false, 0: { transcript: '世界' } },
        ],
      };
      expect(recognitionText(event)).toEqual({ final: 'hello world', interim: '你好世界' });
    });
  });

  describe('recognitionError', () => {
    it.each([
      ['aborted', ''],
      ['not-allowed', '麦克风权限未开启，请检查系统权限。'],
      ['service-not-allowed', '语音识别服务不可用，请检查系统设置。'],
      ['audio-capture', '未找到可用麦克风，请检查设备连接。'],
      ['network', '无法连接语音识别服务，请检查网络或 WebView2 版本。'],
      ['no-speech', '没有听到语音，请重试。'],
      ['language-not-supported', '当前语言不受语音识别服务支持。'],
      ['unknown', '语音识别失败，请检查麦克风和系统支持。'],
    ])('maps %s', (code, expected) => {
      expect(recognitionError(code)).toBe(expected);
    });
  });

  describe('recognitionStartError', () => {
    it.each([
      [null, '无法启动语音输入'],
      ['boom', '无法启动语音输入'],
      [{ error: 'not-allowed' }, '麦克风权限未开启，请检查系统权限。'],
      [{ error: 'service-not-allowed' }, '麦克风权限未开启，请检查系统权限。'],
      [{ name: 'NotAllowedError' }, '麦克风权限未开启，请检查系统权限。'],
      [{ name: 'SecurityError' }, '麦克风权限未开启，请检查系统权限。'],
      [{ error: 'network' }, '无法连接语音识别服务，请检查网络或 WebView2 版本。'],
      [{ name: 'NetworkError' }, '无法连接语音识别服务，请检查网络或 WebView2 版本。'],
      [{ name: 'AbortError' }, ''],
      [{ name: 'InvalidStateError' }, '语音输入已在运行，请稍后重试。'],
      [{ name: 'NotSupportedError' }, '当前系统的 WebView 不支持语音识别。'],
      [{ error: 'other', name: 'OtherError' }, '无法启动语音输入'],
    ])('maps %o', (failure, expected) => {
      expect(recognitionStartError(failure)).toBe(expected);
    });
  });

  describe('nativeRecognitionError', () => {
    it.each([
      ['no_recognizer', '系统没有安装当前语言的本地听写引擎。'],
      ['permission_denied', 'Windows 麦克风权限未开启，请在系统隐私设置中允许桌面应用访问麦克风。'],
      ['no_audio_device', '未找到可用的 Windows 麦克风设备，请检查设备连接和默认输入设备。'],
      ['start_failed', 'Windows 本地听写未能启动，请检查系统语音和麦克风设置。'],
      ['start_timeout', 'Windows 本地听写启动超时，请检查系统语音设置后重试。'],
      ['recognition_ended', 'Windows 本地听写意外结束，请重试；已经识别的文字会保留。'],
      ['recognition_failed', '本地语音识别失败，请重试。'],
      ['finish_timeout', '本地听写未在超时前结束，已强制停止。'],
      ['unknown', '本地听写不可用，请检查麦克风和系统语音设置。'],
    ])('maps %s', (code, expected) => {
      expect(nativeRecognitionError(code)).toBe(expected);
    });
  });
});
