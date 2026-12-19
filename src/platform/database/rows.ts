/**
 * ------------------
 * schema_migrations の行
 * ------------------
 * 適用済み migration 1件分で、version が主キー、applied_at は適用した時刻の UTC 文字列である。
 */
export interface SchemaMigrationRow {
  version: number;
  applied_at: string;
}

/**
 * ------------------
 * bots の行
 * ------------------
 * Bot 1体分の登録で、application_id と bot_user_id は未取得なら空文字列、enabled は1が有効・0が無効を表す。
 */
export interface BotRow {
  bot_id: string;
  display_name: string;
  application_id: string;
  bot_user_id: string;
  enabled: number;
}

/**
 * ------------------
 * guilds の行
 * ------------------
 * 把握済みサーバー1件分で、name は未取得なら空文字列、created_at は最初に記録した時刻である。
 */
export interface GuildRow {
  guild_id: string;
  name: string;
  created_at: string;
}

/**
 * ------------------
 * users の行
 * ------------------
 * 把握済みユーザー1件分で、username は未取得なら空文字列、created_at は最初に記録した時刻である。
 */
export interface UserRow {
  user_id: string;
  username: string;
  created_at: string;
}

/**
 * ------------------
 * guild_settings の行
 * ------------------
 * サーバー単位の設定 JSON を guild_id 主キーで持ち、revision は保存のたびに1増える版数である。
 */
export interface GuildSettingsRow {
  guild_id: string;
  settings_json: string;
  revision: number;
  updated_at: string;
}

/**
 * ------------------
 * user_settings の行
 * ------------------
 * ユーザー単位の設定 JSON を user_id 主キーで持ち、revision は保存のたびに1増える版数である。
 */
export interface UserSettingsRow {
  user_id: string;
  settings_json: string;
  revision: number;
  updated_at: string;
}

/**
 * ------------------
 * dictionaries の行
 * ------------------
 * 読み上げ辞書の器1件分で、(scope, scope_id) が一意、revision は項目の追加・削除で進む版数である。
 */
export interface DictionaryRow {
  dictionary_id: string;
  scope: string;
  scope_id: string;
  revision: number;
  created_at: string;
  updated_at: string;
}

/**
 * ------------------
 * dictionary_entries の行
 * ------------------
 * 辞書項目1件分で、(scope, scope_id, word) が一意、reading が読み上げ時の置換先になる。
 * dictionary_id は所属する辞書の器を指し、scope 系は検索用の複製である。
 */
export interface DictionaryEntryRow {
  entry_id: string;
  dictionary_id: string;
  scope: string;
  scope_id: string;
  word: string;
  reading: string;
  created_at: string;
  updated_at: string;
}

/**
 * ------------------
 * audio_engine_settings の行
 * ------------------
 * 音声エンジン1台分の設定 JSON を engine_id 主キーで持ち、revision は保存ごとに進む版数である。
 */
export interface AudioEngineSettingsRow {
  engine_id: string;
  config_json: string;
  revision: number;
  updated_at: string;
}

/**
 * ------------------
 * read_aloud_settings の行
 * ------------------
 * 読み上げ設定を (scope, scope_id) 主キーで持ち、settings_json の中身は保存時に検証済みの形である。
 * revision は初回保存で1、以降の上書きで1ずつ増える。
 */
export interface ReadAloudSettingsRow {
  scope: string;
  scope_id: string;
  settings_json: string;
  revision: number;
  updated_at: string;
}

/**
 * ------------------
 * audit_logs の行
 * ------------------
 * 監査記録1件分で、id は自動採番、details_json は詳細の JSON 文字列、target は対象が無ければ空文字列である。
 */
export interface AuditLogRow {
  id: number;
  actor: string;
  action: string;
  target: string;
  details_json: string;
  created_at: string;
}

/**
 * ------------------
 * event_idempotency_keys の行
 * ------------------
 * 処理済み判定キー1件分で、(handler_key, idempotency_key) が主キー、expires_at を過ぎた行は無効として扱う。
 */
export interface EventIdempotencyKeyRow {
  handler_key: string;
  idempotency_key: string;
  expires_at: string;
  created_at: string;
}

/**
 * ------------------
 * gateway_sessions の行
 * ------------------
 * Bot ごとの Gateway セッションで、session_id と resume_gateway_url は未接続なら空文字列である。
 * last_sequence は受信済み最大シーケンスで、-1 はまだ何も受けていない状態を表す。
 */
export interface GatewaySessionRow {
  bot_id: string;
  session_id: string;
  resume_gateway_url: string;
  last_sequence: number;
  bot_user_id: string;
  updated_at: string;
}

/**
 * ------------------
 * event_inbox の行
 * ------------------
 * 受信イベント1件分で、payload_json が本文、status は pending / processing / acked / dead のいずれかである。
 * not_before が null なら即時処理可、lease 系3列が null なら誰も確保していない。
 * attempts は確保のたびに増える試行回数、last_error は直近の失敗理由で未失敗なら null である。
 */
export interface EventInboxRow {
  event_id: string;
  correlation_id: string;
  bot_id: string;
  session_id: string;
  sequence: number;
  event_type: string;
  ordering_key: string;
  occurred_at: string;
  received_at: string;
  bot_user_id: string;
  payload_json: string;
  status: string;
  attempts: number;
  not_before: string | null;
  lease_until: string | null;
  lease_owner: string | null;
  lease_token: string | null;
  last_error: string | null;
}

/**
 * ------------------
 * event_dead_letters の行
 * ------------------
 * 処理を諦めたイベントの退避先で、reason に諦めた理由、attempts に試行回数を残す。
 * payload_json は保持期限を過ぎると空オブジェクト文字列へ置き換えられる。
 */
export interface EventDeadLetterRow {
  event_id: string;
  bot_id: string;
  event_type: string;
  reason: string;
  attempts: number;
  payload_json: string;
  created_at: string;
}

/**
 * ------------------
 * worker_instances の行
 * ------------------
 * ワーカー実体1件分で、instance_id が主キー、status は online が生存中を表す。
 * last_heartbeat が古い行は、status が online のままでも停止した実体とみなす材料になる。
 */
export interface WorkerInstanceRow {
  instance_id: string;
  worker_id: string;
  role: string;
  bot_id: string;
  started_at: string;
  last_heartbeat: string;
  status: string;
}

/**
 * ------------------
 * discord_operations の行
 * ------------------
 * Discord への操作1件分の記録で、status が進行状態、response_ref は応答の参照先で未確定なら null である。
 * error_message は失敗理由で、成功時や未完了時は null になり得る。
 */
export interface DiscordOperationRow {
  operation_id: string;
  bot_id: string;
  operation: string;
  status: string;
  response_ref: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * ------------------
 * guild_feature_settings の行
 * ------------------
 * サーバー機能設定1キー分で、(guild_id, setting_key) が主キー、setting_json は値の JSON 文字列である。
 */
export interface GuildFeatureSettingRow {
  guild_id: string;
  setting_key: string;
  setting_json: string;
  updated_at: string;
}

/**
 * ------------------
 * guild_user_blacklist の行
 * ------------------
 * サーバー内ブラックリスト1件分で、(guild_id, user_id) が主キー、reason は理由が無ければ空文字列である。
 */
export interface GuildUserBlacklistRow {
  guild_id: string;
  user_id: string;
  reason: string;
  created_at: string;
}

/**
 * ------------------
 * sticky_messages の行
 * ------------------
 * チャンネル固定メッセージの設定1件分で、(guild_id, channel_id) が主キーである。
 * message_id は掲示中のメッセージ ID で、未掲示なら空文字列、content が掲示本文である。
 */
export interface StickyMessageRow {
  guild_id: string;
  channel_id: string;
  message_id: string;
  content: string;
  updated_at: string;
}

/**
 * ------------------
 * point_accounts の行
 * ------------------
 * サーバー×メンバーのポイント口座で、balance は負にならない残高である。
 * earned_today は earned_date（UTC 日付）の獲得分、last_earned_at は最終獲得時刻で未獲得なら空文字列である。
 */
export interface PointAccountRow {
  guild_id: string;
  user_id: string;
  balance: number;
  earned_today: number;
  earned_date: string;
  last_earned_at: string;
}

/**
 * ------------------
 * point_ledger の行
 * ------------------
 * ポイント増減1件分の台帳で、event_key が一意な冪等キー、delta は符号付き増減量である。
 * reason は earn / lottery / game / shop などの発生源を表す文字列である。
 */
export interface PointLedgerRow {
  transaction_id: string;
  event_key: string;
  guild_id: string;
  user_id: string;
  delta: number;
  reason: string;
  created_at: string;
}

/**
 * ------------------
 * shop_items の行
 * ------------------
 * サーバーのショップ商品1件分で、(guild_id, item_id) が主キー、price は正の価格である。
 * enabled は1が販売中・0が販売停止、role_id は購入時に付与するロールである。
 */
export interface ShopItemRow {
  guild_id: string;
  item_id: string;
  name: string;
  price: number;
  role_id: string;
  enabled: number;
  created_at: string;
}

/**
 * ------------------
 * user_inventory の行
 * ------------------
 * メンバーの所持品1件分で、(guild_id, user_id, item_id) が主キーである。
 * role_status は pending がロール付与待ち、fulfilled が付与済みで、role_id は購入時点の付与対象ロールである。
 */
export interface UserInventoryRow {
  guild_id: string;
  user_id: string;
  item_id: string;
  purchased_at: string;

  role_status: 'pending' | 'fulfilled';

  role_id: string;
}

/**
 * ------------------
 * omikuji_draws の行
 * ------------------
 * おみくじ1回分で、(guild_id, user_id, draw_date) が主キーとなり1日1回を担保する。
 * draw_date は UTC 日付、result は引いた結果の文字列である。
 */
export interface OmikujiDrawRow {
  guild_id: string;
  user_id: string;
  draw_date: string;
  result: string;
}

/**
 * ------------------
 * star_feature_actions の行
 * ------------------
 * 冪等再実行用の結果保存で、event_key が主キー、result_json は初回実行の戻り値を復元する JSON である。
 */
export interface StarFeatureActionRow {
  event_key: string;
  result_json: string;
  created_at: string;
}

/**
 * ------------------
 * site_notify_cursors の行
 * ------------------
 * サイト通知の種別ごとの最終処理 ID を kind 主キーで持ち、last_id は後退しない。
 */
export interface SiteNotifyCursorRow {
  kind: string;
  last_id: number;
  updated_at: string;
}

/**
 * ------------------
 * abuse_scores の行
 * ------------------
 * サーバー×メンバーの乱用スコアで、(guild_id, user_id) が主キー、score は累積値である。
 */
export interface AbuseScoreRow {
  guild_id: string;
  user_id: string;
  score: number;
  updated_at: string;
}

/**
 * ------------------
 * premium_usage の行
 * ------------------
 * サーバーの日次利用量で、(guild_id, day, kind) が主キー、amount はその日の累計である。
 */
export interface PremiumUsageRow {
  guild_id: string;
  day: string;
  kind: string;
  amount: number;
}

/**
 * ------------------
 * trusted_guilds の行
 * ------------------
 * DB に登録された許可サーバー1件分で、added_by は登録者が不明なら空文字列である。
 * 環境変数で許可されたサーバーはこのテーブルには現れない。
 */
export interface TrustedGuildRow {
  guild_id: string;
  added_by: string;
  created_at: string;
}

/**
 * ------------------
 * blocked_guilds の行
 * ------------------
 * 遮断サーバー1件分で、reason は遮断理由、added_by は登録者が不明なら空文字列である。
 */
export interface BlockedGuildRow {
  guild_id: string;
  reason: string;
  added_by: string;
  created_at: string;
}

/**
 * ------------------
 * invite_links の行
 * ------------------
 * 招待リンク1件分で、(guild_id, code) が主キー、owner_id が発行者、channel_id が発行先である。
 */
export interface InviteLinkRow {
  guild_id: string;
  code: string;
  owner_id: string;
  channel_id: string;
  created_at: string;
}

/**
 * ------------------
 * invite_joins の行
 * ------------------
 * 招待経由の参加記録1件分で、join_id が主キー、code と inviter_id は招待元不明なら null である。
 * left_at が null の間は在籍中を表し、退出時に時刻が入る。
 */
export interface InviteJoinRow {
  join_id: string;
  guild_id: string;
  member_id: string;
  code: string | null;
  inviter_id: string | null;
  joined_at: string;
  left_at: string | null;
}

/**
 * ------------------
 * recruitments の行
 * ------------------
 * 募集1件分で、recruitment_id が主キー、status は open / closed の2値である。
 * channel_id と message_id は投稿前は空文字列、closed_at は締切時刻で未締切なら null である。
 */
export interface RecruitmentRow {
  recruitment_id: string;
  guild_id: string;
  channel_id: string;
  message_id: string;
  creator_id: string;
  title: string;
  schedule: string;
  body: string;
  note: string;
  capacity: number;
  status: string;
  created_at: string;
  closed_at: string | null;
}

/**
 * ------------------
 * recruitment_participants の行
 * ------------------
 * 募集への参加1件分で、(recruitment_id, user_id) が主キー、joined_at が参加時刻である。
 */
export interface RecruitmentParticipantRow {
  recruitment_id: string;
  user_id: string;
  joined_at: string;
}
