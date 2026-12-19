/**
 * ------------------
 * コマンド定義の公開
 * ------------------
 * ./commands.js の READ_ALOUD_COMMANDS を読み上げサーフェスの入口から公開する。
 */
export * from './commands.js';
/**
 * ------------------
 * 辞書解決の公開
 * ------------------
 * ./dictionary.js のスコープ統合・版ハッシュ・最長一致置換を公開する。
 */
export * from './dictionary.js';
/**
 * ------------------
 * 音声合成とキャッシュの公開
 * ------------------
 * ./engine.js の VoicevoxEngine・AudioCache・AudioSynthesizer と話速・音量の上下限を公開する。
 */
export * from './engine.js';
/**
 * ------------------
 * イベント登録の公開
 * ------------------
 * ./events.js の registerReadAloudEvents と ReadAloudDeps を公開する。
 */
export * from './events.js';
/**
 * ------------------
 * 読み上げキューの公開
 * ------------------
 * ./queue.js の SpeechQueue と上限 SPEECH_QUEUE_LIMIT を公開する。
 */
export * from './queue.js';
/**
 * ------------------
 * 音声サービスの公開
 * ------------------
 * ./service.js の ReadAloudVoiceService とその依存型を公開する。
 */
export * from './service.js';
/**
 * ------------------
 * 設定解決の公開
 * ------------------
 * ./settings.js の既定値と3スコープ解決を公開する。
 */
export * from './settings.js';
/**
 * ------------------
 * 文字起こしの公開
 * ------------------
 * ./transcribe.js の VoiceTranscriber・WhisperSttEngine と音声変換の補助関数を公開する。
 * command-handlers はここに含めず、events が直接 import する。
 */
export * from './transcribe.js';
