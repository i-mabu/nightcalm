function normalizeLimit(maxCodePoints: number): number {
  if (Number.isNaN(maxCodePoints) || maxCodePoints <= 0) return 0;
  return Math.floor(maxCodePoints);
}

function codePointLength(text: string): number {
  return Array.from(text).length;
}

/**
 * ------------------
 * コードポイント単位の切り詰め
 * ------------------
 * サロゲートペアを割らないようコードポイント数で数え、上限以内なら元の文字列をそのまま返す。
 * 上限が NaN・0以下なら空文字列を返し、小数部分は切り捨てる。省略記号は付けない。
 */
export function truncateToCodePoints(
  text: string,
  maxCodePoints: number,
): string {
  const limit = normalizeLimit(maxCodePoints);
  if (limit === 0) return '';
  if (text.length <= limit) return text;
  const points = Array.from(text);
  return points.length <= limit ? text : points.slice(0, limit).join('');
}

/**
 * ------------------
 * 省略記号付きの切り詰め
 * ------------------
 * 上限を超える場合だけ末尾1コードポイント分を「…」へ置き換え、全体を上限以内に収める。
 * 上限が1なら省略記号だけになり、上限が NaN・0以下なら空文字列を返す。
 */
export function truncateWithEllipsis(
  text: string,
  maxCodePoints: number,
): string {
  const limit = normalizeLimit(maxCodePoints);
  if (limit === 0) return '';
  const points = Array.from(text);
  if (points.length <= limit) return text;
  return `${points.slice(0, limit - 1).join('')}…`;
}

function omittedSuffix(omitted: number): string {
  return omitted > 0 ? `\n…ほか${omitted}件` : '';
}

/**
 * ------------------
 * 行単位リストの切り詰め
 * ------------------
 * 見出しと行を改行で連結し、上限に収まる行までを残して残りを「…ほかN件」で示す。
 * 1行目すら入らない場合はその行自体を切り詰め、見出しだけで上限に達する場合は見出しを省略形にする。
 * 上限が NaN・0以下なら空文字列を返し、行が空なら見出しだけを上限内に収める。
 */
export function truncateLines(
  lines: readonly string[],
  maxLength: number,
  header = '',
): string {
  const limit = normalizeLimit(maxLength);
  if (limit === 0) return '';
  if (lines.length === 0) {
    return header ? truncateWithEllipsis(header, limit) : '';
  }

  const prefix = header ? `${header}\n` : '';
  const whole = `${prefix}${lines.join('\n')}`;
  if (codePointLength(whole) <= limit) return whole;

  const prefixLength = codePointLength(prefix);
  if (prefixLength >= limit) {
    return truncateWithEllipsis(header, limit);
  }

  const kept: string[] = [];
  let keptLength = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const lineLength = codePointLength(line);
    const candidateLength =
      kept.length === 0 ? lineLength : keptLength + 1 + lineLength;
    const omittedAfterKeeping = lines.length - (index + 1);
    const total =
      prefixLength +
      candidateLength +
      codePointLength(omittedSuffix(omittedAfterKeeping));
    if (total > limit) break;
    kept.push(line);
    keptLength = candidateLength;
  }

  if (kept.length === 0) {
    const suffix = omittedSuffix(lines.length - 1);
    const room = limit - prefixLength - codePointLength(suffix) - 1;
    if (room < 0) {
      return truncateWithEllipsis(whole, limit);
    }
    return `${prefix}${truncateToCodePoints(lines[0]!, room)}…${suffix}`;
  }

  const omitted = lines.length - kept.length;
  return `${prefix}${kept.join('\n')}${omittedSuffix(omitted)}`;
}
