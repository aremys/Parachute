// Prints the chat id of whoever last messaged your bot. Send your bot "hi" first.
import 'dotenv/config';

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) {
  console.error('Set TELEGRAM_BOT_TOKEN in .env first.');
  process.exit(1);
}
const res = await fetch(`https://api.telegram.org/bot${token}/getUpdates`);
const json = await res.json();
const chats = new Map();
for (const u of json.result || []) {
  const c = u.message?.chat;
  if (c) chats.set(c.id, c.username || c.first_name || c.title);
}
if (!chats.size) console.log('No messages yet. Send your bot any message in Telegram, then run this again.');
for (const [id, name] of chats) console.log(`TELEGRAM_CHAT_ID=${id}   (${name})`);
