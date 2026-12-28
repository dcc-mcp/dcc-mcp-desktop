import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { appendTranscript, nativeRecognitionError, recognitionError, recognitionStartError, recognitionText } from '../src/windows/main/cuemesh/speechRecognition.ts';

const result = (transcript, isFinal) => ({ isFinal, 0: { transcript } });

test('only commits newly finalized speech while showing the current interim result', () => {
  const previousFinal = result('之前的文字', true);
  const draft = result('正在识别', false);
  assert.deepEqual(recognitionText({ resultIndex: 1, results: [previousFinal, draft] }), { final: '', interim: '正在识别' });
  const finished = result('新的文字', true);
  assert.deepEqual(recognitionText({ resultIndex: 1, results: [previousFinal, finished] }), { final: '新的文字', interim: '' });
});

test('joins recognition segments without merging words or splitting CJK text', () => {
  assert.deepEqual(recognitionText({
    resultIndex: 0,
    results: [
      result('create', true),
      result('a cube', true),
      result('still', false),
      result('listening', false),
    ],
  }), { final: 'create a cube', interim: 'still listening' });
  assert.deepEqual(recognitionText({
    resultIndex: 0,
    results: [result('打开', true), result('场景', true), result('创建', false), result('立方体', false)],
  }), { final: '打开场景', interim: '创建立方体' });
});

test('appends dictation with natural boundaries while preserving draft whitespace', () => {
  assert.equal(appendTranscript('Create', 'a cube'), 'Create a cube');
  assert.equal(appendTranscript('请创建', '立方体'), '请创建立方体');
  assert.equal(appendTranscript('创建', 'cube'), '创建 cube');
  assert.equal(appendTranscript('First line\n', 'second line'), 'First line\nsecond line');
  assert.equal(appendTranscript('Keep this', '   '), 'Keep this');
});

test('handles missing alternatives and reports actionable recognition errors', () => {
  assert.deepEqual(recognitionText({ resultIndex: 0, results: [{ isFinal: false }] }), { final: '', interim: '' });
  assert.match(recognitionError('network'), /网络/);
  assert.match(recognitionError('not-allowed'), /权限/);
  assert.match(recognitionError('audio-capture'), /麦克风/);
  assert.equal(recognitionError('aborted'), '');
  assert.match(nativeRecognitionError('no_recognizer'), /本地听写引擎/);
  assert.match(nativeRecognitionError('permission_denied'), /权限/);
  assert.match(nativeRecognitionError('no_audio_device'), /麦克风设备/);
  assert.match(nativeRecognitionError('start_failed'), /未能启动/);
  assert.match(nativeRecognitionError('recognition_ended'), /意外结束/);
  assert.match(nativeRecognitionError('recognition_failed'), /识别失败/);
  assert.match(nativeRecognitionError('finish_timeout'), /超时/);
  assert.match(nativeRecognitionError('unavailable'), /麦克风/);
});

test('reports synchronous Web Speech permission failures with an actionable message', () => {
  const permission = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
  assert.match(recognitionStartError(permission), /权限/);
  assert.match(recognitionStartError({ error: 'service-not-allowed' }), /权限/);
  assert.equal(recognitionStartError(Object.assign(new Error('cancelled'), { name: 'AbortError' })), '');
});

test('Windows native speech bridge reports an unsupported engine without opening the microphone',
  { skip: process.platform !== 'win32' }, () => {
    const script = fileURLToPath(new URL('../src-tauri/src/windows_voice.ps1', import.meta.url));
    const powershell = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
    const result = spawnSync(powershell, [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
    ], {
      // The timeout bounds cold PowerShell startup too. The unsupported locale must still
      // exit successfully with exactly one no_recognizer event and no microphone request.
      encoding: 'utf8', timeout: 90_000, windowsHide: true,
      env: { ...process.env, DCC_MCP_VOICE_LANGUAGE: 'zz-ZZ' },
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    const events = result.stdout.trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
    assert.deepEqual(events, [{ type: 'error', text: 'no_recognizer' }]);
  });
