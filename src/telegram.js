import { config } from './config.js';

export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// chatId: a Telegram chat id, or null for website watches (no Telegram message).
export async function sendTelegram(html, chatId = config.telegramChatId) {
  if (!config.telegramToken || !chatId) {
    console.log('[telegram not configured]\n' + html.replace(/<[^>]+>/g, ''));
    return { ok: false, skipped: true };
  }
  const res = await fetch(`https://api.telegram.org/bot${config.telegramToken}/sendMessage`, {
    signal: AbortSignal.timeout(15000),
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text: html,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }),
  });
  const json = await res.json();
  if (!json.ok) console.error('Telegram error:', json.description);
  return json;
}

export function signalLines(signals) {
  return signals
    .filter((s) => s.points >= 0.5)
    .sort((a, b) => b.points - a.points)
    .map(
      (s) =>
        `• <b>${esc(s.label)}</b> (+${Math.round(s.points)}): ${esc(s.detail)}\n  <i>source: ${esc(s.source?.endpoint || '')} at ${esc(
          (s.source?.fetchedAt || '').slice(11, 19),
        )} UTC</i>`,
    )
    .join('\n');
}

// ---- plain-English helpers for alerts ----
export const bigNum = (x) => {
  const n = Number(x);
  if (!isFinite(n)) return String(x);
  return n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : n >= 1 ? n.toFixed(0) : n.toPrecision(2);
};
export const sol = (lamports) => (Number(lamports) / 1e9).toFixed(Number(lamports) >= 1e9 ? 2 : 4);

export function ripcordLine(threshold, demo) {
  return demo
    ? `Ripcord: <b>${threshold}</b>/100 · <i>demo setting, so it fires early to show you how it works (normal is 60)</i>`
    : `Ripcord: <b>${threshold}</b>/100`;
}

function plainSignal(s) {
  const num = (re) => (String(s.detail).match(re) || [])[1];
  switch (s.id) {
    case 'depth': return `Money is leaving the pool (down ${num(/down ([\d.]+%)/) || 'sharply'} since watching began)`;
    case 'sells': { const m = String(s.detail).match(/(\d+) sells vs (\d+) buys/); return m ? `Sellers outnumber buyers (${m[1]} sells vs ${m[2]} buys in 5 min)` : 'Sellers outnumber buyers'; }
    case 'price': return `The price is dropping (${num(/Price ([+-]?[\d.]+%)/) || 'fast'} in 5 min)`;
    case 'whale': return `One wallet sold ${num(/sold (\$[\d,.]+[kM]?)/) || 'a lot'} in 10 min`;
    case 'dev': return 'The creator is selling';
    case 'quality': return 'CoinGecko rates this token low';
    default: return s.detail;
  }
}

export function reasons(signals, max = 3) {
  const top = (signals || []).filter((s) => s.points >= 0.5).sort((a, b) => b.points - a.points).slice(0, max);
  return top.length ? top.map((s) => `• ${esc(plainSignal(s))}`).join('\n') : '• Small warning signs added up past your line';
}
