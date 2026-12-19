/**
 * ------------------
 * 星燈イベント登録の公開口
 * ------------------
 * ../backstage/events.js の handleGeneralGuildCreate と registerGeneralEvents を
 * general 側の入口として公開する。実装と説明は定義元にある。
 */
export {
  handleGeneralGuildCreate,
  registerGeneralEvents,
} from '../backstage/events.js';
