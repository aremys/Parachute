// Telegram bot. Compact by design: few buttons, refreshes edit the same message,
// and typing "/" shows command suggestions. Anyone can check tokens. Only the owner
// chat (TELEGRAM_CHAT_ID) can start or stop a watch.
import { config } from './config.js';
import { state, log, reset } from './state.js';
import { runPreflight } from './preflight.js';
import { armShadow, suggestWallet } from './shadow.js';
import { esc } from './telegram.js';
import { trendingPools, newPools } from './coingecko.js';
import { resolveToken } from './resolve.js';

const API = () => `https://api.telegram.org/bot${config.telegramToken}`;
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const DOT = { red: '🔴', amber: '🟠', green: '🟢', unknown: '⚪' };
const COMMANDS = [
  { command: 'start', description: 'Start Parachute' },
  { command: 'check', description: 'Pre-flight check a token before you buy' },
  { command: 'trending', description: 'Trending Solana tokens, one tap to check' },
  { command: 'new', description: 'Newest Solana pools, where most rugs happen' },
  { command: 'watch', description: 'Watch a token (add "demo" for a fast ripcord)' },
  { command: 'status', description: 'Current risk and exit' },
  { command: 'stop', description: 'Stop watching' },
  { command: 'help', description: 'How Parachute works' },
];

async function tg(method, body) {
  const res = await fetch(`${API()}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.json();
}

const kb = (rows) => (rows ? { reply_markup: { inline_keyboard: rows } } : {});
const send = (chatId, html, rows) => tg('sendMessage', { chat_id: chatId, text: html, parse_mode: 'HTML', disable_web_page_preview: true, ...kb(rows) });
const edit = (chatId, messageId, html, rows) =>
  tg('editMessageText', { chat_id: chatId, message_id: messageId, text: html, parse_mode: 'HTML', disable_web_page_preview: true, ...kb(rows) });
const typing = (chatId) => tg('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
const btn = (text, data) => ({ text, callback_data: data });

const hhmm = (iso) => (iso || '').slice(11, 16);
const pct = (v) => (v == null ? '–' : `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`);
const money = (x) => (x == null ? 'n/a' : x >= 1e6 ? `$${(x / 1e6).toFixed(1)}M` : x >= 1e3 ? `$${(x / 1e3).toFixed(0)}k` : `$${Math.round(x)}`);
const ago = (iso) => {
  if (!iso) return '';
  const m = (Date.now() - Date.parse(iso)) / 60000;
  return m < 1 ? 'just now' : m < 60 ? `${Math.round(m)}m` : m < 2880 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};
const mintOf = (pool) => (pool.baseTokenId || '').replace(/^solana_/, '');
const ENDPOINT_NAME = (ep = '') =>
  ep.endsWith('/info') ? 'token info' : ep.endsWith('/trades') ? 'trades' : ep.endsWith('/top_holders') ? 'top holders' : ep.includes('/pools') ? 'pools' : 'CoinGecko';

const MENU = [[btn('🔥 Trending', 'trending'), btn('🆕 New launches', 'new')]];

// ---------------- messages ----------------
const WELCOME =
  '🪂 <b>Parachute</b>\nI check Solana tokens for rug risk before you buy.\n\nSend a <b>name</b>, <b>address</b> or <b>link</b> to try it, like <code>bonk</code>.';

const HELP =
  '🪂 <b>How it works</b>\n\n' +
  '1. <b>Check</b>: send a token name, address or link, get 🟢 🟠 or 🔴.\n' +
  '2. <b>Watch</b>: I keep an eye on it while you hold. 🪂 Watch uses the real ripcord (60). 🧪 Demo fires early so you can see it work.\n' +
  '3. <b>Exit</b>: if it starts to rug, I sell for you and tell you why.\n\n' +
  '<i>Type / for commands.</i>';

// Need-to-know pre-flight: verdict, the few things worth knowing, nothing else.
export function formatPreflight(r) {
  const sym = esc(r.token.symbol || 'This token');
  const items = r.flags.slice(0, 4).map((f) => `${f.level === 'red' ? '🔴' : '🟠'} ${esc(f.text)}`);
  return (
    `${DOT[r.verdict]} <b>${sym}: ${esc(r.headline)}</b>\n${esc(r.summary)}` +
    `\n<code>${esc(r.mint)}</code>` +
    (items.length ? `\n\n${items.join('\n')}` : '') +
    `\n\n<i>Not a guarantee · data by CoinGecko</i>`
  );
}

export function formatStatus() {
  const a = state.armed;
  const f = state.fired;
  if (f) {
    return f.shadow
      ? `🪂 <b>Ripcord pulled (shadow)</b> at ${hhmm(f.at)} UTC · risk ${f.score}/100\n${f.failed ? 'No route would have landed.' : `The exit would have returned <b>${(f.receivedLamports / 1e9).toFixed(4)} SOL</b> via ${esc(f.route)}.`}`
      : `🪂 <b>Ripcord pulled</b> at ${hhmm(f.at)} UTC · risk ${f.score}/100\n${f.sig ? `<a href="https://solscan.io/tx/${f.sig}">View transaction</a>` : 'No exit landed.'}`;
  }
  if (!a) return '📡 Not watching anything.\nPaste a token address to check it, then tap <b>Watch</b>.';
  const l = state.latest;
  const top = (l?.signals || [])
    .filter((s) => s.points >= 0.5)
    .sort((x, y) => y.points - x.points)
    .slice(0, 3)
    .map((s) => `• ${esc(s.detail)}`)
    .join('\n');
  const score = l?.score ?? 0;
  const bar = '▰'.repeat(Math.round(score / 10)) + '▱'.repeat(10 - Math.round(score / 10));
  return (
    `📡 <b>${esc(a.token?.symbol || '')}</b> · ${a.mode === 'shadow' ? 'shadow' : 'live'}${a.demo ? ' · demo' : ''}\n` +
    `${bar} <b>${score}</b>/100 · ripcord ${a.threshold}\n` +
    `${top || 'No warning signs right now.'}\n` +
    `<i>${state.health?.ok ? 'Exit verified' : 'Exit needs re-arming'} · checked ${hhmm(l?.at)} UTC</i>`
  );
}

const STATUS_ROWS = () => (state.armed && !state.fired ? [[btn('🔄 Refresh', 'r:status'), btn('⏹ Stop', 'stop')]] : [[btn('🔄 Refresh', 'r:status')]]);

async function poolsMessage(kind) {
  const { pools, source } = kind === 'trending' ? await trendingPools() : await newPools();
  const top = pools.filter((p) => MINT_RE.test(mintOf(p))).slice(0, 5);
  if (!top.length) return { html: 'CoinGecko returned no pools right now. Try again in a minute.', rows: [[btn('🔄 Refresh', `r:${kind}`)]] };
  const title = kind === 'trending' ? '🔥 <b>Trending on Solana</b>' : '🆕 <b>Newest Solana pools</b> <i>(where most rugs happen)</i>';
  const lines = top.map(
    (p, i) =>
      `<b>${i + 1}. ${esc(String(p.name).split(' / ')[0])}</b> · ${money(p.reserveUsd)} · ${pct(p.priceChange.h1)} 1h${kind === 'new' ? ` · ${ago(p.createdAt) === 'just now' ? 'launched just now' : `${ago(p.createdAt)} old`}` : ''}\n<code>${mintOf(p)}</code>`,
  );
  return {
    html: `${title}\n\n${lines.join('\n\n')}\n\n<i>Tap an address to copy it, or a number to check it · CoinGecko · ${hhmm(source.fetchedAt)} UTC</i>`,
    rows: [top.map((p, i) => btn(String(i + 1), `check:${mintOf(p)}`)), [btn('🔄 Refresh', `r:${kind}`)]],
  };
}

// ---------------- actions ----------------
function isOwner(chatId) {
  if (!config.telegramChatId) return true; // no owner set yet: this is your own bot
  return String(chatId) === String(config.telegramChatId);
}

const awaiting = new Map(); // chatId -> 'check' | 'watch'

async function doCheck(chatId, input) {
  if (!input) {
    awaiting.set(chatId, 'check');
    return send(chatId, 'Send a token name, address or link:');
  }
  typing(chatId);
  let mint = MINT_RE.test(input) ? input : null;
  let note = '';
  if (!mint || !(await isToken(mint))) {
    const res = await resolveToken(input);
    if (!res.matches.length) {
      return send(chatId, res.how === 'search' ? `I couldn't find a Solana token called "${esc(res.query)}".` : "That address isn't a token or pool I can find on CoinGecko.");
    }
    const exactSym = (m) => String(m.symbol || '').toLowerCase() === String(res.query || '').toLowerCase();
    const lookalikes = res.how === 'search' ? res.matches.filter(exactSym) : [];
    const dominant =
      lookalikes.length > 1 &&
      ((lookalikes[0].listed && !lookalikes[1].listed) || lookalikes[0].reserveUsd >= 20 * (lookalikes[1].reserveUsd || 0));
    if (lookalikes.length > 1 && !dominant) {
      const lines = lookalikes.slice(0, 4).map((m, i) => `<b>${i + 1}. ${esc(m.symbol)}</b>${m.listed ? ' · ✅ listed on CoinGecko' : ''} · ${money(m.reserveUsd)} liquidity\n<code>${m.mint}</code>`);
      return send(
        chatId,
        `⚠️ <b>${lookalikes.length} tokens are called ${esc(res.query.toUpperCase())}.</b> Copycats are common. The official one is first.\n\n${lines.join('\n\n')}\n\n<i>Tap a number to check it.</i>`,
        [lookalikes.slice(0, 4).map((m, i) => btn(String(i + 1), `check:${m.mint}`))],
      );
    }
    mint = res.matches[0].mint;
    if (res.how === 'search') {
      note = res.matches[0].listed ? `Found <b>${esc(res.matches[0].symbol || '')}</b> ✅ listed on CoinGecko.` : `Found <b>${esc(res.matches[0].symbol || '')}</b>, the most traded match.`;
      if (dominant) note += ` ⚠️ ${lookalikes.length - 1} copycat${lookalikes.length > 2 ? 's use' : ' uses'} the same name, so always check the address.`;
      note += '\n';
    }
    if (res.how === 'pool') note = 'That was a pool address, so I checked its token.\n';
  }
  const r = await runPreflight(mint);
  return send(chatId, note + formatPreflight(r), [[btn('🪂 Watch it', `watch:${mint}`), btn('🧪 Demo watch', `demo:${mint}`)]]);
}

async function isToken(mint) {
  try {
    const { pools } = await import('./coingecko.js').then((m) => m.tokenPools(mint));
    return pools.length > 0;
  } catch {
    return false;
  }
}

async function doWatch(chatId, mint, demo = false) {
  if (!isOwner(chatId)) return send(chatId, 'Only the owner of this Parachute can start a watch.');
  if (!mint || !MINT_RE.test(mint)) {
    awaiting.set(chatId, 'watch');
    return send(chatId, 'Paste the address of the token to watch:');
  }
  const msg = await send(chatId, '🪂 Packing the parachute: finding a holder and testing exits…');
  const id = msg.result?.message_id;
  try {
    const wallet = (await suggestWallet(mint)).address;
    await armShadow({ owner: wallet, mint, demoThreshold: demo ? 5 : null });
    return id ? edit(chatId, id, formatStatus(), STATUS_ROWS()) : send(chatId, formatStatus(), STATUS_ROWS());
  } catch (e) {
    const html = `⚠️ Couldn't start watching: ${esc(e.message)}`;
    return id ? edit(chatId, id, html) : send(chatId, html);
  }
}

async function doStop(chatId) {
  if (!isOwner(chatId)) return send(chatId, 'Only the owner can stop a watch.');
  if (state.armed?.mode === 'live') return send(chatId, 'A live parachute is disarmed from the dashboard, because your wallet has to sign it.');
  if (!state.armed && !state.fired) return send(chatId, 'Nothing to stop.');
  reset();
  log('Shadow watch stopped from Telegram.');
  return send(chatId, '⏹ Stopped watching.');
}

async function handle(msg) {
  const chatId = msg.chat.id;
  const text = (msg.text || '').trim();
  if (!text) return;
  const [first, ...args] = text.split(/\s+/);
  const cmd = first.split('@')[0].toLowerCase();
  log(`Telegram: "${text.slice(0, 60)}" from chat ${chatId}`);
  try {
    if (!first.startsWith('/')) {
      const pending = awaiting.get(chatId);
      awaiting.delete(chatId);
      if (pending === 'watch' && MINT_RE.test(first)) return doWatch(chatId, first);
      return doCheck(chatId, text); // a name, $SYMBOL, address or link
    }
    awaiting.delete(chatId);
    switch (cmd) {
      case '/start':
        return send(chatId, WELCOME, MENU);
      case '/help':
        return send(chatId, HELP, MENU);
      case '/check':
        return doCheck(chatId, args.join(' '));
      case '/watch':
        return doWatch(chatId, args[0], args.includes('demo'));
      case '/trending':
      case '/new': {
        typing(chatId);
        const m = await poolsMessage(cmd.slice(1));
        return send(chatId, m.html, m.rows);
      }
      case '/status':
        return send(chatId, formatStatus(), STATUS_ROWS());
      case '/stop':
        return doStop(chatId);
      default:
        return send(chatId, 'Send a token name, address or link to check it.');
    }
  } catch (e) {
    log(`Telegram command failed: ${e.message}`);
    return send(chatId, `⚠️ ${esc(e.message)}`);
  }
}

async function handleButton(q) {
  const chatId = q.message?.chat?.id;
  const messageId = q.message?.message_id;
  const [action, arg] = String(q.data || '').split(':');
  tg('answerCallbackQuery', { callback_query_id: q.id }).catch(() => {});
  if (!chatId) return;
  log(`Telegram button: ${q.data} from chat ${chatId}`);
  try {
    if (action === 'check') return doCheck(chatId, arg);
    if (action === 'watch') return doWatch(chatId, arg, false);
    if (action === 'demo') return doWatch(chatId, arg, true);
    if (action === 'stop') return doStop(chatId);
    if (action === 'help') return send(chatId, HELP);
    if (action === 'status') return send(chatId, formatStatus(), STATUS_ROWS());
    if (action === 'trending' || action === 'new') {
      const m = await poolsMessage(action);
      return send(chatId, m.html, m.rows);
    }
    if (action === 'r') {
      // Refresh in place instead of adding another message
      if (arg === 'status') return edit(chatId, messageId, formatStatus(), STATUS_ROWS());
      const m = await poolsMessage(arg);
      return edit(chatId, messageId, m.html, m.rows);
    }
  } catch (e) {
    log(`Telegram button failed: ${e.message}`);
    return send(chatId, `⚠️ ${esc(e.message)}`);
  }
}

// ---------------- polling ----------------
export async function startBot() {
  if (!config.telegramToken) {
    log('Telegram bot off: TELEGRAM_BOT_TOKEN is empty in .env');
    return;
  }
  const me = await tg('getMe', {}).catch((e) => ({ ok: false, description: e.message }));
  if (!me.ok) {
    log(`Telegram bot can't start: ${me.description}. Check TELEGRAM_BOT_TOKEN in .env.`);
    return;
  }
  await tg('deleteWebhook', { drop_pending_updates: false }).catch(() => {}); // a webhook blocks getUpdates
  // "/" suggestions: register commands for every scope, and make the menu button open them.
  for (const scope of [{ type: 'default' }, { type: 'all_private_chats' }, { type: 'all_group_chats' }]) {
    await tg('setMyCommands', { commands: COMMANDS, scope }).catch(() => {});
  }
  await tg('setChatMenuButton', { menu_button: { type: 'commands' } }).catch(() => {});
  await tg('setMyShortDescription', { short_description: 'Check a Solana token before you buy. Get out before a rug finishes. Data by CoinGecko.' }).catch(() => {});
  if (!config.telegramChatId) log('Note: TELEGRAM_CHAT_ID is empty, so anyone who finds your bot can start or stop a watch.');
  log(`Telegram bot @${me.result.username} is listening. Open it in Telegram and send /start.`);

  let offset = 0;
  let lastError = '';
  for (;;) {
    try {
      const res = await fetch(`${API()}/getUpdates?timeout=30&offset=${offset}&allowed_updates=${encodeURIComponent('["message","callback_query"]')}`);
      const json = await res.json();
      if (!json.ok) {
        const msg =
          json.error_code === 409
            ? 'Telegram says another copy of Parachute is already reading this bot. Close the other PowerShell window running npm start, then restart.'
            : `Telegram error: ${json.description}`;
        if (msg !== lastError) log(msg);
        lastError = msg;
        await new Promise((r) => setTimeout(r, 5000));
        continue;
      }
      if (lastError) log('Telegram connection restored.');
      lastError = '';
      for (const u of json.result || []) {
        offset = u.update_id + 1;
        if (u.message) handle(u.message);
        else if (u.callback_query) handleButton(u.callback_query);
      }
    } catch (e) {
      const msg = `Telegram unreachable (${e.message}). Retrying…`;
      if (msg !== lastError) log(msg);
      lastError = msg;
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}
